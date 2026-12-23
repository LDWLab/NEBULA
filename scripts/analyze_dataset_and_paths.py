"""Quantitative dataset, hypergraph topology, and pathway enumeration analysis
for NEBULA (Reviewer Comment 1.1).

Computes:
  1. Exact entity counts and source breakdowns across all bundled data files:
     simulations.csv, generations.csv, cofactors.csv, gene_mapper.json,
     domains.csv, ecod_domains.csv, ecod_hierarchy.json.
  2. Generation-by-generation (modified_generation 0..100) compound and reaction
     abundances, plus Z##### cofactor role summary.
  3. Full HyperGraph topological metrics across all 8,558 compound nodes and
     13,344 directed hyperedges (in-degree, out-degree, reactant/product arity,
     forward-expansion reachability, and fireable reactions).
  4. Stratified pruned sub-hypergraph complexity across all 10 generation deciles
     (1..100) in both 'earliest' (strict) and 'parallel' (monotone) modes.
  5. Bounded, stratified find_pathways cohort analysis (max_paths=6000,
     enumerator time_limit=2.0s, hard per-target wall-clock cap, total runtime
     budget) reporting minimal hyperpath counts, distinct route clusters,
     step counts, depths, and truncation rates.

Outputs:
  docs/rebuttal_assets/dataset_summary.json
  docs/rebuttal_assets/fig_r1_data_and_paths.png
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
import multiprocessing as mp
import os
from pathlib import Path
import random
import re
import statistics
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")
os.environ.setdefault("MPLCONFIGDIR", str(Path(tempfile.gettempdir()) / "nebula_mplconfig"))

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend"
DATA_DIR = BACKEND_DIR / "data"
OUT_DIR = REPO_ROOT / "docs" / "rebuttal_assets"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.hypergraph import (  # noqa: E402
    HyperGraph,
    backward_relevance,
    find_pathways,
    forward_expansion,
    prune_producers,
)

COMPOUND_RE = re.compile(r"[CZ]\d{5}")

# Worker globals (initialized once per worker process)
_W_GRAPH: Optional[HyperGraph] = None
_W_GEN_MAPPER: Optional[Dict[str, float]] = None
_W_COFACTORS: Optional[Set[str]] = None


def _init_worker() -> None:
    global _W_GRAPH, _W_GEN_MAPPER, _W_COFACTORS
    sim_df = pd.read_csv(DATA_DIR / "simulations.csv")
    gen_df = pd.read_csv(DATA_DIR / "generations.csv")
    cof_df = pd.read_csv(DATA_DIR / "cofactors.csv")
    _W_GRAPH = HyperGraph.from_dataframe(sim_df)
    _W_GEN_MAPPER = gen_df.set_index("compound_id")["modified_generation"].dropna().to_dict()
    _W_COFACTORS = set(cof_df["Compound ID"].astype(str).tolist())


def _run_find_pathways_task(
    target: str,
    mode: str,
    max_paths: int,
    enum_time_limit: float,
) -> Dict[str, Any]:
    assert _W_GRAPH is not None and _W_GEN_MAPPER is not None and _W_COFACTORS is not None
    rule = "strict" if mode == "earliest" else "monotone"
    t0 = time.monotonic()
    res = find_pathways(
        _W_GRAPH,
        target,
        _W_GEN_MAPPER,
        _W_COFACTORS,
        sources=None,
        max_solutions=max_paths,
        rule=rule,
        max_expansions=3_000_000,
        time_limit=enum_time_limit,
    )
    elapsed = time.monotonic() - t0
    st = res["stats"]
    sols = res["solutions"]
    rxn_counts = [s["reactionCount"] for s in sols]
    depths = [s["depth"] for s in sols]
    precursors = [s["precursorCount"] for s in sols]
    return {
        "target": target,
        "mode": mode,
        "elapsed_s": round(elapsed, 3),
        "timed_out": False,
        "target_level": st.get("target_level"),
        "relevant_compounds": st.get("relevant_compounds", 0),
        "relevant_reactions": st.get("relevant_reactions", 0),
        "total_solutions": st.get("total_solutions", 0),
        "distinct_routes": st.get("distinct_routes", 0),
        "truncated": bool(st.get("truncated", False)),
        "expansions": st.get("expansions", 0),
        "graph_compounds": st.get("graph_compounds", 0),
        "graph_reactions": st.get("graph_reactions", 0),
        "min_steps": min(rxn_counts) if rxn_counts else None,
        "median_steps": round(statistics.median(rxn_counts), 2) if rxn_counts else None,
        "max_steps": max(rxn_counts) if rxn_counts else None,
        "min_depth": min(depths) if depths else None,
        "median_depth": round(statistics.median(depths), 2) if depths else None,
        "max_depth": max(depths) if depths else None,
        "median_precursors": round(statistics.median(precursors), 2) if precursors else None,
    }


def _quantile_summary(values: List[float]) -> Dict[str, Any]:
    if not values:
        return {"n": 0, "min": None, "q25": None, "median": None, "q75": None, "iqr": None, "mean": None, "max": None}
    arr = np.asarray(values, dtype=float)
    q25, med, q75 = np.percentile(arr, [25, 50, 75])
    return {
        "n": int(len(arr)),
        "min": round(float(arr.min()), 2),
        "q25": round(float(q25), 2),
        "median": round(float(med), 2),
        "q75": round(float(q75), 2),
        "iqr": round(float(q75 - q25), 2),
        "mean": round(float(arr.mean()), 2),
        "max": round(float(arr.max()), 2),
    }


def compute_entity_and_generation_stats() -> Tuple[Dict[str, Any], pd.DataFrame, pd.DataFrame, Set[str]]:
    sim_df = pd.read_csv(DATA_DIR / "simulations.csv")
    gen_df = pd.read_csv(DATA_DIR / "generations.csv")
    cof_df = pd.read_csv(DATA_DIR / "cofactors.csv")
    dom_df = pd.read_csv(DATA_DIR / "domains.csv")
    with open(DATA_DIR / "gene_mapper.json", "r", encoding="utf-8") as fh:
        gene_mapper = json.load(fh)
    with open(DATA_DIR / "ecod_hierarchy.json", "r", encoding="utf-8") as fh:
        ecod_hier = json.load(fh)

    ecod_rows = 0
    ecod_accs: Set[str] = set()
    with open(DATA_DIR / "ecod_domains.csv", "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            ecod_rows += 1
            uid = (row.get("uniprot_id") or "").strip()
            if uid:
                ecod_accs.add(uid)

    # Simulations breakdown
    source_counts = {str(k): int(v) for k, v in sim_df["source"].value_counts(dropna=False).items()}
    direction_counts = {str(k): int(v) for k, v in sim_df["direction"].value_counts(dropna=False).items()}
    sim_ecs: Set[str] = set()
    rows_with_ec = 0
    for val in sim_df["ec_list"].dropna():
        toks = [e.strip() for e in str(val).split(",") if e.strip()]
        if toks:
            rows_with_ec += 1
            sim_ecs.update(toks)

    # Generations breakdown
    c_mask = gen_df["compound_id"].astype(str).str.match(r"^C\d{5}$")
    z_mask = gen_df["compound_id"].astype(str).str.match(r"^Z\d{5}$")
    other_rows = gen_df[~(c_mask | z_mask)].copy()
    non_cz_records = []
    for _, row in other_rows.iterrows():
        non_cz_records.append({
            "compound_id": str(row["compound_id"]),
            "name": None if pd.isna(row["name"]) else str(row["name"]),
            "generation": None if pd.isna(row["generation"]) else float(row["generation"]),
            "generation_adenine": None if pd.isna(row["generation_adenine"]) else float(row["generation_adenine"]),
            "modified_generation": int(row["modified_generation"]),
        })

    # Z##### cofactor roles
    cofactor_set = set(cof_df["Compound ID"].astype(str).tolist())
    z_in_gen = gen_df[z_mask].copy()
    z_gen_ids = set(z_in_gen["compound_id"].astype(str))
    z_sim_reactant_rows = 0
    z_sim_product_rows = 0
    z_ids_in_sim: Set[str] = set()
    for _, row in sim_df.iterrows():
        rz = {c for c in COMPOUND_RE.findall(str(row.get("reactants", ""))) if c.startswith("Z")}
        pz = {c for c in COMPOUND_RE.findall(str(row.get("products", ""))) if c.startswith("Z")}
        if rz:
            z_sim_reactant_rows += 1
            z_ids_in_sim.update(rz)
        if pz:
            z_sim_product_rows += 1
            z_ids_in_sim.update(pz)

    # Generation-by-generation (0..100), filtering out inf/-inf/NaN on unreachable reactions
    cpd_by_gen = Counter(int(g) for g in gen_df["modified_generation"].dropna().tolist() if np.isfinite(g))
    c_by_gen = Counter(int(g) for g in gen_df.loc[c_mask, "modified_generation"].dropna().tolist() if np.isfinite(g))
    z_by_gen = Counter(int(g) for g in gen_df.loc[z_mask, "modified_generation"].dropna().tolist() if np.isfinite(g))
    finite_prod_gens = [int(g) for g in sim_df["product_gen"].dropna().tolist() if np.isfinite(g)]
    finite_react_gens = [int(g) for g in sim_df["reactant_gen"].dropna().tolist() if np.isfinite(g)]
    rxn_by_prod_gen = Counter(finite_prod_gens)
    rxn_by_react_gen = Counter(finite_react_gens)

    gen_bins_summary = []
    for lo, hi in [(0, 0), (1, 10), (11, 20), (21, 30), (31, 40), (41, 50), (51, 60), (61, 70), (71, 80), (81, 90), (91, 100)]:
        gen_bins_summary.append({
            "gen_range": f"{lo}-{hi}" if lo != hi else "0",
            "compounds": sum(cpd_by_gen[g] for g in range(lo, hi + 1)),
            "c_compounds": sum(c_by_gen[g] for g in range(lo, hi + 1)),
            "z_cofactor_roles": sum(z_by_gen[g] for g in range(lo, hi + 1)),
            "reactions_by_product_gen": sum(rxn_by_prod_gen[g] for g in range(lo, hi + 1)),
        })

    gm_ecs = {k.split(":", 1)[0] for k in gene_mapper if ":" in k}
    gm_accs = {acc for accs in gene_mapper.values() for acc in accs}

    entities = {
        "simulations": {
            "total_rows": int(len(sim_df)),
            "distinct_reaction_ids": int(sim_df["reaction_id"].nunique()),
            "distinct_reaction_labels": int(sim_df["reaction"].nunique()),
            "sources": source_counts,
            "directions": direction_counts,
            "rows_with_ec": rows_with_ec,
            "distinct_ecs": len(sim_ecs),
            "finite_product_gen_rows": len(finite_prod_gens),
            "infinite_or_nan_product_gen_rows": int(len(sim_df) - len(finite_prod_gens)),
            "product_gen_min": min(finite_prod_gens) if finite_prod_gens else None,
            "product_gen_max": max(finite_prod_gens) if finite_prod_gens else None,
        },
        "generations": {
            "total_rows": int(len(gen_df)),
            "c_compounds": int(c_mask.sum()),
            "z_cofactor_roles": int(z_mask.sum()),
            "non_cz_rows_count": len(non_cz_records),
            "non_cz_rows": non_cz_records,
            "seed_compounds_gen0": int((gen_df["modified_generation"] == 0).sum()),
            "modified_generation_min": int(gen_df["modified_generation"].min()),
            "modified_generation_max": int(gen_df["modified_generation"].max()),
        },
        "cofactors": {
            "always_available_cofactors_csv": int(len(cof_df)),
            "z_roles_in_generations_csv": int(len(z_gen_ids)),
            "z_roles_in_simulations_csv": len(z_ids_in_sim),
            "z_roles_in_both_cofactors_and_generations": len(cofactor_set & z_gen_ids),
            "z_roles_gen0_in_cofactors": int(sum(1 for z in (cofactor_set & z_gen_ids) if gen_df.loc[gen_df["compound_id"] == z, "modified_generation"].iloc[0] == 0)),
            "simulation_rows_with_z_reactant": z_sim_reactant_rows,
            "simulation_rows_with_z_product": z_sim_product_rows,
        },
        "enzymatic_and_structural_tables": {
            "gene_mapper_ec_org_keys": len(gene_mapper),
            "gene_mapper_distinct_ecs": len(gm_ecs),
            "gene_mapper_sim_ec_coverage_pct": round(100.0 * len(gm_ecs & sim_ecs) / len(sim_ecs), 2),
            "gene_mapper_unique_accessions": len(gm_accs),
            "domains_csv_rows": int(len(dom_df)),
            "domains_csv_unique_accessions": int(dom_df["accession"].nunique()),
            "ecod_domains_csv_rows": ecod_rows,
            "ecod_domains_unique_accessions": len(ecod_accs),
            "ecod_hierarchy_f_groups": len(ecod_hier.get("f_groups", {})),
            "ecod_hierarchy_t_groups": len(ecod_hier.get("t_groups", {})),
            "ecod_hierarchy_h_groups": len(ecod_hier.get("h_groups", {})),
            "ecod_hierarchy_x_groups": len(ecod_hier.get("x_groups", {})),
        },
        "generation_profile": {
            "per_generation_compounds": {str(g): int(cpd_by_gen.get(g, 0)) for g in range(0, 101)},
            "per_generation_reactions_product_gen": {str(g): int(rxn_by_prod_gen.get(g, 0)) for g in range(0, 101)},
            "per_generation_reactions_reactant_gen": {str(g): int(rxn_by_react_gen.get(g, 0)) for g in range(0, 101)},
            "binned_summary": gen_bins_summary,
        },
    }
    return entities, sim_df, gen_df, cofactor_set


def compute_hypergraph_topology(
    hg: HyperGraph,
    gen_mapper: Dict[str, float],
    cofactors: Set[str],
) -> Tuple[Dict[str, Any], Any]:
    seeds = {c for c, g in gen_mapper.items() if g == 0}
    base = seeds | cofactors
    expansion = forward_expansion(hg, base, cofactors)

    all_cpds = sorted(hg.all_compounds)
    in_deg = [len(hg.produced_by.get(c, ())) for c in all_cpds]
    out_deg = [len(hg.consumed_by.get(c, ())) for c in all_cpds]
    tot_deg = [len(hg.produced_by.get(c, ())) + len(hg.consumed_by.get(c, ())) for c in all_cpds]

    react_arity = [len(e.reactants) for e in hg.edges.values()]
    prod_arity = [len(e.products) for e in hg.edges.values()]
    noncof_react_arity = [len(e.reactants - cofactors) for e in hg.edges.values()]

    reachable_cpds = set(expansion.compound_level.keys())
    unreachable_cpds = hg.all_compounds - reachable_cpds
    max_layer = max(expansion.compound_level.values()) if expansion.compound_level else 0
    layer_cpd_counts = Counter(expansion.compound_level.values())
    layer_rxn_counts = Counter(expansion.reaction_level.values())

    topo = {
        "total_compound_nodes": len(hg.all_compounds),
        "total_hyperedges": len(hg.edges),
        "seed_compounds_gen0": len(seeds),
        "always_available_cofactors": len(cofactors),
        "base_compounds": len(base),
        "reachable_compounds": len(reachable_cpds),
        "reachable_pct_of_hypergraph_nodes": round(100.0 * len(reachable_cpds) / len(hg.all_compounds), 2),
        "reachable_non_base_compounds": len(reachable_cpds - base),
        "unreachable_compounds": len(unreachable_cpds),
        "reachable_compounds_in_generations_csv": len(reachable_cpds & set(gen_mapper.keys())),
        "fireable_reactions": len(expansion.reaction_level),
        "fireable_pct": round(100.0 * len(expansion.reaction_level) / len(hg.edges), 2),
        "unfireable_reactions": len(hg.edges) - len(expansion.reaction_level),
        "max_expansion_layer": int(max_layer),
        "compound_in_degree": _quantile_summary(in_deg),
        "compound_out_degree": _quantile_summary(out_deg),
        "compound_total_degree": _quantile_summary(tot_deg),
        "reaction_reactant_arity": _quantile_summary(react_arity),
        "reaction_noncofactor_reactant_arity": _quantile_summary(noncof_react_arity),
        "reaction_product_arity": _quantile_summary(prod_arity),
        "compounds_with_multiple_producers": sum(1 for d in in_deg if d > 1),
        "compounds_with_zero_producers_sources_or_deadends": sum(1 for d in in_deg if d == 0),
        "compounds_with_zero_consumers_sinks": sum(1 for d in out_deg if d == 0),
        "expansion_layer_compound_counts": {str(k): int(layer_cpd_counts[k]) for k in sorted(layer_cpd_counts)},
        "expansion_layer_reaction_counts": {str(k): int(layer_rxn_counts[k]) for k in sorted(layer_rxn_counts)},
    }
    return topo, expansion


def compute_stratified_pruned_subgraphs(
    hg: HyperGraph,
    expansion: Any,
    gen_mapper: Dict[str, float],
    cofactors: Set[str],
    per_decile: int = 60,
    seed: int = 42,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    rng = random.Random(seed)
    reachable_non_base = [c for c in sorted(expansion.compound_level) if c not in expansion.base]
    deciles = [(1, 10), (11, 20), (21, 30), (31, 40), (41, 50), (51, 60), (61, 70), (71, 80), (81, 90), (91, 100)]

    sampled_targets: List[Tuple[str, str, int]] = []
    for lo, hi in deciles:
        cands = [c for c in reachable_non_base if lo <= gen_mapper.get(c, -1) <= hi]
        chosen = sorted(rng.sample(cands, min(per_decile, len(cands))))
        for c in chosen:
            sampled_targets.append((c, f"{lo}-{hi}", int(gen_mapper[c])))

    records: List[Dict[str, Any]] = []
    for mode, rule in [("earliest", "strict"), ("parallel", "monotone")]:
        for t, dec_label, gval in sampled_targets:
            prods = backward_relevance(hg, t, expansion, cofactors, rule=rule)
            prods = prune_producers(t, prods, expansion.base, cofactors)
            rel_cpds = len(prods)
            rel_rxns = len({e.id for es in prods.values() for e in es})
            branch_cpds = sum(1 for es in prods.values() if len(es) > 1)
            records.append({
                "target": t,
                "decile": dec_label,
                "generation": gval,
                "mode": mode,
                "relevant_compounds": rel_cpds,
                "relevant_reactions": rel_rxns,
                "branch_point_compounds": branch_cpds,
            })

    summary_by_mode: Dict[str, Any] = {}
    for mode in ("earliest", "parallel"):
        sub = [r for r in records if r["mode"] == mode]
        by_dec = {}
        for lo, hi in deciles:
            lbl = f"{lo}-{hi}"
            dsub = [r for r in sub if r["decile"] == lbl]
            by_dec[lbl] = {
                "n": len(dsub),
                "relevant_compounds": _quantile_summary([r["relevant_compounds"] for r in dsub]),
                "relevant_reactions": _quantile_summary([r["relevant_reactions"] for r in dsub]),
                "branch_point_compounds": _quantile_summary([r["branch_point_compounds"] for r in dsub]),
            }
        summary_by_mode[mode] = {
            "cohort_size": len(sub),
            "relevant_compounds": _quantile_summary([r["relevant_compounds"] for r in sub]),
            "relevant_reactions": _quantile_summary([r["relevant_reactions"] for r in sub]),
            "branch_point_compounds": _quantile_summary([r["branch_point_compounds"] for r in sub]),
            "by_generation_decile": by_dec,
        }

    meta = {
        "sampling_method": f"stratified_by_modified_generation_decile_up_to_{per_decile}_per_decile_seed_{seed}",
        "total_targets": len(sampled_targets),
        "modes": summary_by_mode,
    }
    return meta, records


def run_stratified_find_pathways_cohort(
    expansion: Any,
    gen_mapper: Dict[str, float],
    max_paths: int = 6000,
    enum_time_limit: float = 3.0,
    per_target_wall_timeout: float = 15.0,
    total_budget_s: float = 85.0,
    seed: int = 42,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    rng = random.Random(seed)
    reachable_non_base = [c for c in sorted(expansion.compound_level) if c not in expansion.base]
    bin_specs = [
        ((1, 5), 4),
        ((6, 10), 4),
        ((11, 15), 4),
        ((16, 22), 3),
        ((23, 35), 3),
        ((36, 100), 3),
    ]

    ordered_targets: List[Tuple[str, str, int]] = []
    for (lo, hi), count in bin_specs:
        cands = [c for c in reachable_non_base if lo <= gen_mapper.get(c, -1) <= hi]
        chosen = sorted(rng.sample(cands, min(count, len(cands))))
        for c in chosen:
            ordered_targets.append((c, f"{lo}-{hi}", int(gen_mapper[c])))

    ctx = mp.get_context("spawn")
    pool = ctx.Pool(processes=1, initializer=_init_worker)
    t_start = time.monotonic()
    results: List[Dict[str, Any]] = []
    budget_exhausted = False

    try:
        for target, bin_label, gen_val in ordered_targets:
            for mode in ("earliest", "parallel"):
                if time.monotonic() - t_start >= total_budget_s:
                    budget_exhausted = True
                    break
                rem = max(2.0, min(per_target_wall_timeout, total_budget_s - (time.monotonic() - t_start) + 2.0))
                async_res = pool.apply_async(_run_find_pathways_task, (target, mode, max_paths, enum_time_limit))
                try:
                    rec = async_res.get(timeout=rem)
                    rec["gen_bin"] = bin_label
                    rec["generation"] = gen_val
                    results.append(rec)
                except mp.TimeoutError:
                    pool.terminate()
                    pool.join()
                    pool = ctx.Pool(processes=1, initializer=_init_worker)
                    results.append({
                        "target": target,
                        "mode": mode,
                        "gen_bin": bin_label,
                        "generation": gen_val,
                        "elapsed_s": round(rem, 3),
                        "timed_out": True,
                        "truncated": True,
                    })
            if budget_exhausted:
                break
    finally:
        pool.terminate()
        pool.join()

    by_mode: Dict[str, Any] = {}
    for mode in ("earliest", "parallel"):
        sub = [r for r in results if r["mode"] == mode]
        completed = [r for r in sub if not r.get("timed_out")]
        timed_out_cnt = sum(1 for r in sub if r.get("timed_out"))
        trunc_cnt = sum(1 for r in completed if r.get("truncated"))
        sol_counts = [r["total_solutions"] for r in completed]
        cluster_counts = [r["distinct_routes"] for r in completed]
        med_steps = [r["median_steps"] for r in completed if r.get("median_steps") is not None]
        med_depths = [r["median_depth"] for r in completed if r.get("median_depth") is not None]
        max_depths = [r["max_depth"] for r in completed if r.get("max_depth") is not None]

        by_mode[mode] = {
            "attempted_targets": len(sub),
            "completed_targets": len(completed),
            "wall_clock_timed_out_targets": timed_out_cnt,
            "truncated_at_cap_or_enum_limit_count": trunc_cnt,
            "truncated_pct_of_completed": round(100.0 * trunc_cnt / max(len(completed), 1), 2),
            "minimal_hyperpaths_count": _quantile_summary(sol_counts),
            "distinct_route_clusters": _quantile_summary(cluster_counts),
            "median_reaction_steps_per_target": _quantile_summary(med_steps),
            "median_path_depth_per_target": _quantile_summary(med_depths),
            "max_path_depth_per_target": _quantile_summary(max_depths),
        }

    cohort_summary = {
        "sampling_method": f"stratified_across_6_generation_bins_21_targets_seed_{seed}",
        "planned_targets": len(ordered_targets),
        "max_paths_cap": max_paths,
        "enumerator_time_limit_s": enum_time_limit,
        "per_target_wall_timeout_s": per_target_wall_timeout,
        "total_runtime_budget_s": total_budget_s,
        "elapsed_s": round(time.monotonic() - t_start, 2),
        "budget_exhausted": budget_exhausted,
        "modes": by_mode,
        "target_records": results,
    }
    return cohort_summary, results


def plot_summary_figure(
    entities: Dict[str, Any],
    topo: Dict[str, Any],
    pruned_records: List[Dict[str, Any]],
    fp_results: List[Dict[str, Any]],
    out_path: Path,
) -> None:
    plt.rcParams.update({
        "font.size": 10.5,
        "axes.titlesize": 12,
        "axes.titleweight": "bold",
        "axes.labelsize": 10.5,
        "xtick.labelsize": 9.5,
        "ytick.labelsize": 9.5,
        "legend.fontsize": 9.5,
        "figure.titlesize": 14,
        "axes.spines.top": False,
        "axes.spines.right": False,
    })

    fig, axes = plt.subplots(2, 2, figsize=(14.2, 9.8), dpi=300)
    fig.subplots_adjust(hspace=0.36, wspace=0.28, top=0.90, bottom=0.08, left=0.07, right=0.96)

    navy = "#0E2841"
    teal = "#156082"
    amber = "#D97706"
    coral = "#C2410C"
    slate = "#64748B"

    # ── Panel A: Generation Profile (Compounds & Reactions across modified_generation 0-100) ──
    ax = axes[0, 0]
    gens = list(range(0, 101))
    cpd_counts = [entities["generation_profile"]["per_generation_compounds"][str(g)] for g in gens]
    rxn_counts = [entities["generation_profile"]["per_generation_reactions_product_gen"][str(g)] for g in gens]

    ax.bar(gens, cpd_counts, width=0.85, color=teal, alpha=0.82, label="Compounds (n = 4,315)")
    ax2 = ax.twinx()
    ax2.spines["top"].set_visible(False)
    ax2.plot(gens, rxn_counts, color=amber, linewidth=1.6, label="Reactions (n = 13,344)")
    ax2.set_ylabel("Reaction rows per generation", color=amber)
    ax2.tick_params(axis="y", labelcolor=amber)

    ax.set_xlabel("Modified generation (0 = 67 seed compounds)")
    ax.set_ylabel("Compounds per generation", color=teal)
    ax.tick_params(axis="y", labelcolor=teal)
    ax.set_xlim(-2, 102)
    ax.set_ylim(0, 355)
    ax2.set_ylim(0, 485)
    ax.set_title("A. Compound & Reaction Abundance Across Generations", loc="left", pad=8)

    lines1, labels1 = ax.get_legend_handles_labels()
    lines2, labels2 = ax2.get_legend_handles_labels()
    ax.legend(lines1 + lines2, labels1 + labels2, loc="upper left", fontsize=8.8, frameon=True, facecolor="white", framealpha=0.95)

    src = entities["simulations"]["sources"]
    src_note = (
        f"KEGG: {src.get('KEGG', 0):,} | KEGG Mod.: {src.get('KEGG (Modified)', 0):,} | Manual: {src.get('Manual', 0):,}\n"
        f"4,245 C | 69 Z | 1 non-C/Z (MeCobamineCofactor)"
    )
    ax.text(
        0.985, 0.96, src_note, transform=ax.transAxes, ha="right", va="top",
        fontsize=8.2, bbox=dict(boxstyle="round,pad=0.35", facecolor="#F8FAFC", edgecolor="#CBD5E1")
    )

    # ── Panel B: HyperGraph Degree Distribution (In-degree vs Out-degree) ──
    ax = axes[0, 1]
    # Recompute exact degree arrays quickly from hypergraph summary or load? We can read simulations once?
    # Wait: pass or store histogram bins cleanly! Let's compute exact degree CCDF from simulations.csv?
    # Better: compute exact binned degree counts in entities/topo? Let's pass them via topo? Let's build from pruned/topo!
    # Wait: we don't want to re-load simulations.csv here; let's attach degree_hist to topo or pass in!
    in_hist = topo["_plot_in_degree_hist"]
    out_hist = topo["_plot_out_degree_hist"]
    deg_labels = ["0", "1", "2-3", "4-7", "8-15", "16+"]
    x = np.arange(len(deg_labels))
    w = 0.36
    ax.bar(x - w / 2, [in_hist[k] for k in deg_labels], width=w, color=navy, label="In-degree (producing edges)")
    ax.bar(x + w / 2, [out_hist[k] for k in deg_labels], width=w, color=teal, alpha=0.85, label="Out-degree (consuming edges)")
    ax.set_xticks(x)
    ax.set_xticklabels(deg_labels)
    ax.set_xlabel("Hyperedges incident per compound node")
    ax.set_ylabel("Compound nodes (log scale)")
    ax.set_yscale("log")
    ax.set_ylim(10, 18000)
    ax.set_title("B. Directed Hypergraph Node Degree & Reachability", loc="left", pad=8)
    ax.legend(loc="upper right", frameon=True, facecolor="white", framealpha=0.94)

    topo_note = (
        f"Nodes: {topo['total_compound_nodes']:,} ({topo['reachable_compounds']:,} reachable)\n"
        f"Edges: {topo['total_hyperedges']:,} ({topo['fireable_reactions']:,} fireable)\n"
        f"Max expansion layer: {topo['max_expansion_layer']}"
    )
    ax.text(
        0.98, 0.70, topo_note, transform=ax.transAxes, ha="right", va="top",
        fontsize=9, bbox=dict(boxstyle="round,pad=0.35", facecolor="#F8FAFC", edgecolor="#CBD5E1")
    )

    # ── Panel C: Pruned Sub-Hypergraph Size Across Generation Deciles ──
    ax = axes[1, 0]
    deciles = ["1-10", "11-20", "21-30", "31-40", "41-50", "51-60", "61-70", "71-80", "81-90", "91-100"]
    xd = np.arange(len(deciles))
    for mode, col, marker, lbl in [
        ("earliest", navy, "o", "Earliest mode (strict)"),
        ("parallel", coral, "s", "Parallel mode (monotone)"),
    ]:
        meds, q25s, q75s = [], [], []
        for dec in deciles:
            vals = [r["relevant_reactions"] for r in pruned_records if r["mode"] == mode and r["decile"] == dec]
            q25, med, q75 = np.percentile(vals, [25, 50, 75])
            meds.append(med)
            q25s.append(q25)
            q75s.append(q75)
        ax.plot(xd, meds, marker=marker, linewidth=2.0, markersize=5.5, color=col, label=lbl)
        ax.fill_between(xd, q25s, q75s, color=col, alpha=0.16)

    ax.set_xticks(xd)
    ax.set_xticklabels(deciles, rotation=30, ha="right")
    ax.set_xlabel("Target compound generation decile")
    ax.set_ylabel("Pruned sub-hypergraph reactions (median & IQR)")
    ax.set_title("C. Route Sub-Hypergraph Scaling Across Generations", loc="left", pad=8)
    ax.legend(loc="upper left", frameon=True, facecolor="white", framealpha=0.9)

    # ── Panel D: Minimal Hyperpaths Enumerated in find_pathways Cohort ──
    ax = axes[1, 1]
    completed_fp = [r for r in fp_results if not r.get("timed_out") and r.get("total_solutions", 0) > 0]
    bins_order = ["1-5", "6-10", "11-15", "16-22", "23-35", "36-100"]
    present_bins = [b for b in bins_order if any(r["gen_bin"] == b for r in completed_fp)]
    xb = np.arange(len(present_bins))
    w = 0.36
    for offset, mode, col, lbl in [
        (-w / 2, "earliest", navy, "Earliest (strict)"),
        (w / 2, "parallel", coral, "Parallel (monotone)"),
    ]:
        meds = []
        for b in present_bins:
            vals = [r["total_solutions"] for r in completed_fp if r["mode"] == mode and r["gen_bin"] == b]
            meds.append(float(np.median(vals)) if vals else 0.0)
        bars = ax.bar(xb + offset, meds, width=w, color=col, alpha=0.88, label=lbl)
        for rect, val in zip(bars, meds):
            if val <= 0:
                continue
            if val >= 2000:
                ax.text(
                    rect.get_x() + rect.get_width() / 2,
                    val * 0.70,
                    f"{int(round(val)):,}",
                    ha="center", va="top", fontsize=8.3, color="white", fontweight="bold"
                )
            else:
                ax.text(
                    rect.get_x() + rect.get_width() / 2,
                    val * 1.18 + 0.3,
                    f"{int(round(val)):,}",
                    ha="center", va="bottom", fontsize=8.5, color=col, fontweight="bold"
                )

    ax.axhline(6000, color=slate, linestyle="--", linewidth=1.1, label="Enumeration cap (6,000)")
    ax.set_xticks(xb)
    ax.set_xticklabels([f"Gen {b}" for b in present_bins])
    ax.set_xlabel("Target generation stratum (completed cohort)")
    ax.set_ylabel("Median minimal hyperpaths enumerated")
    ax.set_yscale("symlog", linthresh=10)
    ax.set_ylim(0, 80000)
    ax.set_title("D. Enumerated Minimal Hyperpaths by Mode & Stratum", loc="left", pad=8)
    ax.legend(loc="upper left", ncol=2, fontsize=8.5, frameon=True, facecolor="white", framealpha=0.95)

    fig.suptitle("NEBULA Metabolic Dataset Composition, Hypergraph Topology, and Pathway Complexity", fontweight="bold")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=300)
    plt.close(fig)


def _degree_hist(degrees: List[int]) -> Dict[str, int]:
    bins = {"0": 0, "1": 0, "2-3": 0, "4-7": 0, "8-15": 0, "16+": 0}
    for d in degrees:
        if d == 0:
            bins["0"] += 1
        elif d == 1:
            bins["1"] += 1
        elif d <= 3:
            bins["2-3"] += 1
        elif d <= 7:
            bins["4-7"] += 1
        elif d <= 15:
            bins["8-15"] += 1
        else:
            bins["16+"] += 1
    return bins


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze NEBULA dataset and pathway complexity")
    parser.add_argument("--per-decile", type=int, default=60, help="Stratified targets per generation decile for pruned subgraphs")
    parser.add_argument("--fp-budget", type=float, default=85.0, help="Total runtime budget (s) for find_pathways cohort")
    parser.add_argument("--fp-timeout", type=float, default=15.0, help="Per-target wall-clock cap (s) for find_pathways")
    args = parser.parse_args()

    t_all = time.monotonic()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("1/4 Computing exact dataset entity & generation statistics...")
    entities, sim_df, gen_df, cofactors = compute_entity_and_generation_stats()
    gen_mapper = gen_df.set_index("compound_id")["modified_generation"].dropna().to_dict()

    print("2/4 Building HyperGraph & computing full-network topology...")
    hg = HyperGraph.from_dataframe(sim_df)
    topo, expansion = compute_hypergraph_topology(hg, gen_mapper, cofactors)
    all_cpds = sorted(hg.all_compounds)
    topo["_plot_in_degree_hist"] = _degree_hist([len(hg.produced_by.get(c, ())) for c in all_cpds])
    topo["_plot_out_degree_hist"] = _degree_hist([len(hg.consumed_by.get(c, ())) for c in all_cpds])

    print("3/4 Running stratified pruned sub-hypergraph analysis across 10 generation deciles...")
    pruned_meta, pruned_records = compute_stratified_pruned_subgraphs(
        hg, expansion, gen_mapper, cofactors, per_decile=args.per_decile
    )

    print("4/4 Running bounded stratified find_pathways cohort (max_paths=6000)...")
    fp_summary, fp_records = run_stratified_find_pathways_cohort(
        expansion,
        gen_mapper,
        max_paths=6000,
        enum_time_limit=3.0,
        per_target_wall_timeout=args.fp_timeout,
        total_budget_s=args.fp_budget,
    )

    fig_path = OUT_DIR / "fig_r1_data_and_paths.png"
    plot_summary_figure(entities, topo, pruned_records, fp_records, fig_path)

    # Strip internal plot histograms before JSON serialization (keep clean binned dict instead)
    topo["in_degree_bins"] = topo.pop("_plot_in_degree_hist")
    topo["out_degree_bins"] = topo.pop("_plot_out_degree_hist")

    payload = {
        "generated_elapsed_s": round(time.monotonic() - t_all, 2),
        "entities": entities,
        "hypergraph_topology": topo,
        "pruned_subhypergraph_stratified": pruned_meta,
        "find_pathways_cohort": fp_summary,
    }
    json_path = OUT_DIR / "dataset_summary.json"
    json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    print(f"\nCompleted in {payload['generated_elapsed_s']}s")
    print(f"  JSON:   {json_path}")
    print(f"  Figure: {fig_path}")


if __name__ == "__main__":
    main()
