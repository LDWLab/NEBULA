"""Analyze local structural/ECOD coverage and (optionally) live AlphaFold pLDDT
& experimental PDB reliability across NEBULA's protein-EC mapping.

Default offline mode computes exact, reproducible coverage metrics across:
  - backend/data/simulations.csv (3,870 distinct EC numbers)
  - backend/data/gene_mapper.json (EC:organism -> UniProt accessions)
  - backend/data/domains.csv
  - backend/data/ecod_domains.csv & backend/data/ecod_hierarchy.json

Live mode (--fetch-live) additionally queries:
  - UniProtKB REST API (reviewed/Swiss-Prot vs TrEMBL, PDB cross-references <= 5.0 A)
  - AlphaFold Protein Structure Database API (mean pLDDT, pLDDT < 70 / < 50 rates)

Outputs:
  docs/rebuttal_assets/model_reliability_summary.json
"""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import json
import os
from pathlib import Path
import random
import statistics
import sys
import time
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import pandas as pd
import requests

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend"
DATA_DIR = BACKEND_DIR / "data"
OUT_DIR = REPO_ROOT / "docs" / "rebuttal_assets"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.uniprot import EC_TOKEN_RE, EcProteinIndex, EcodIndex  # noqa: E402

CORE_ORGS = {"eco", "hsa", "mja"}
TIER1_ORGS = {
    "sce", "ath", "bsu", "mtu", "pae", "syn", "spo", "stm",
    "mmu", "rno", "dme", "cel", "ddi", "dre", "osa",
    "mac", "mma", "sso", "pfu", "afu", "hal", "mth",
    "hin", "sau", "hpy", "cje", "cal", "spr", "ngo", "sdy",
    "cac", "vch", "zmo", "cre", "zma", "gmx", "mle", "pfa",
}


def compute_offline_summary() -> Dict[str, Any]:
    sim_df = pd.read_csv(DATA_DIR / "simulations.csv")
    domains_df = pd.read_csv(DATA_DIR / "domains.csv")
    with open(DATA_DIR / "gene_mapper.json", "r", encoding="utf-8") as fh:
        gene_mapper: Dict[str, List[str]] = json.load(fh)

    ecod_index = EcodIndex(
        ecod_csv_path=DATA_DIR / "ecod_domains.csv",
        domain_df=domains_df,
        hierarchy_path=DATA_DIR / "ecod_hierarchy.json",
    )
    ec_index = EcProteinIndex(
        gene_mapper=gene_mapper,
        domain_df=domains_df,
        ecod_accessions=ecod_index.accessions,
    )

    # 1. Simulation ECs
    sim_ecs: Set[str] = set()
    rows_with_ec = 0
    for val in sim_df["ec_list"].dropna():
        tokens = [e.strip() for e in str(val).split(",") if e.strip()]
        if tokens:
            rows_with_ec += 1
            sim_ecs.update(tokens)

    # 2. gene_mapper.json breakdown
    gm_ecs: Set[str] = set()
    gm_orgs: Counter = Counter()
    gm_accessions: Set[str] = set()
    gm_acc_ec_pairs = 0
    gm_ec_to_accs: Dict[str, List[str]] = {}
    for key, accs in gene_mapper.items():
        if ":" not in key:
            continue
        ec, org = key.split(":", 1)
        ec = ec.strip()
        org = org.strip()
        gm_ecs.add(ec)
        gm_orgs[org] += 1
        bucket = gm_ec_to_accs.setdefault(ec, [])
        for acc in accs:
            acc_clean = str(acc).strip()
            if acc_clean:
                gm_accessions.add(acc_clean)
                gm_acc_ec_pairs += 1
                if acc_clean not in bucket:
                    bucket.append(acc_clean)

    gm_accs_in_ecod = gm_accessions & ecod_index.accessions
    gm_sim_ecs_covered = sim_ecs & gm_ecs

    # 3. Combined EcProteinIndex (gene_mapper + domains.csv supplement)
    index_ecs_covered = {ec for ec in sim_ecs if ec_index.get_accessions(ec)}
    orphan_ecs = sorted(sim_ecs - index_ecs_covered)
    ecs_with_ecod = 0
    ecs_first_acc_ecod = 0
    index_unique_accs: Set[str] = set()
    for ec in index_ecs_covered:
        items = ec_index.get_accessions(ec)
        for it in items:
            index_unique_accs.add(it["accession"])
        if any(it["has_ecod"] for it in items):
            ecs_with_ecod += 1
        if items and items[0]["has_ecod"]:
            ecs_first_acc_ecod += 1

    # Organism tier distribution across gene_mapper.json keys and accessions
    core_keys = sum(cnt for org, cnt in gm_orgs.items() if org in CORE_ORGS)
    tier1_keys = sum(cnt for org, cnt in gm_orgs.items() if org in TIER1_ORGS)
    other_keys = sum(cnt for org, cnt in gm_orgs.items() if org not in CORE_ORGS and org not in TIER1_ORGS)

    # 4. domains.csv breakdown
    dom_ecs: Set[str] = set()
    for ec_raw in domains_df["ec"].dropna():
        dom_ecs.update(t.strip() for t in EC_TOKEN_RE.split(str(ec_raw)) if t.strip())
    dom_unique_accs = set(domains_df["accession"].dropna().astype(str).str.strip())
    dom_accs_in_ecod = dom_unique_accs & ecod_index.accessions

    # 5. ecod_domains.csv & ecod_hierarchy.json completeness
    ecod_rows = 0
    ecod_multi_segment = 0
    ecod_fids: Set[str] = set()
    hier_exact_f = 0
    hier_t_fallback = 0
    hier_h_fallback = 0
    hier_x_fallback = 0
    hier_unresolved = 0

    with open(DATA_DIR / "ecod_domains.csv", "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            ecod_rows += 1
            rng = (row.get("range") or "").strip()
            if "," in rng:
                ecod_multi_segment += 1
            fid = (row.get("f_id") or "").strip()
            if fid:
                ecod_fids.add(fid)
            segs = fid.split(".")
            if fid in ecod_index.f_groups:
                hier_exact_f += 1
            elif len(segs) >= 3 and ".".join(segs[:3]) in ecod_index.t_groups:
                hier_t_fallback += 1
            elif len(segs) >= 2 and ".".join(segs[:2]) in ecod_index.h_groups:
                hier_h_fallback += 1
            elif len(segs) >= 1 and segs[0] in ecod_index.x_groups:
                hier_x_fallback += 1
            else:
                hier_unresolved += 1

    with open(DATA_DIR / "ecod_hierarchy.json", "r", encoding="utf-8") as fh:
        hier_raw = json.load(fh)

    summary: Dict[str, Any] = {
        "simulations_ec": {
            "total_reaction_rows": int(len(sim_df)),
            "rows_with_ec": rows_with_ec,
            "unique_ecs": len(sim_ecs),
        },
        "gene_mapper": {
            "total_ec_org_keys": len(gene_mapper),
            "unique_ecs_in_gene_mapper": len(gm_ecs),
            "sim_ecs_covered": len(gm_sim_ecs_covered),
            "sim_ecs_coverage_pct": round(100.0 * len(gm_sim_ecs_covered) / len(sim_ecs), 2),
            "unique_accessions": len(gm_accessions),
            "total_ec_accession_links": gm_acc_ec_pairs,
            "accessions_with_ecod": len(gm_accs_in_ecod),
            "accessions_with_ecod_pct": round(100.0 * len(gm_accs_in_ecod) / max(len(gm_accessions), 1), 2),
            "accessions_without_ecod": len(gm_accessions) - len(gm_accs_in_ecod),
            "unique_organism_codes": len(gm_orgs),
            "core_trio_keys": core_keys,
            "tier1_model_org_keys": tier1_keys,
            "other_org_keys": other_keys,
            "top_15_organisms_by_ec_keys": dict(gm_orgs.most_common(15)),
            "reviewed_status_recorded_locally": False,
            "note": (
                "gene_mapper.json stores {ec:org -> [accession, ...]} without an inline "
                "Swiss-Prot/TrEMBL flag or pLDDT score; domains.csv stores 14,751 curated "
                "ECOD-backed rows, while reviewed status, pLDDT, and PDB xrefs require --fetch-live."
            ),
        },
        "ec_protein_index_combined": {
            "sim_ecs_covered_locally": len(index_ecs_covered),
            "sim_ecs_coverage_pct": round(100.0 * len(index_ecs_covered) / len(sim_ecs), 2),
            "orphan_ecs_requiring_live_uniprot_fallback": len(orphan_ecs),
            "orphan_ecs_pct": round(100.0 * len(orphan_ecs) / len(sim_ecs), 2),
            "sample_orphan_ecs": orphan_ecs[:20],
            "ecs_with_at_least_one_ecod_accession": ecs_with_ecod,
            "ecs_with_ecod_pct_of_all_sim_ecs": round(100.0 * ecs_with_ecod / len(sim_ecs), 2),
            "ecs_with_first_ranked_accession_in_ecod": ecs_first_acc_ecod,
            "ecs_first_ranked_ecod_pct_of_covered": round(100.0 * ecs_first_acc_ecod / max(len(index_ecs_covered), 1), 2),
            "unique_accessions_in_index": len(index_unique_accs),
        },
        "domains_csv": {
            "total_rows": int(len(domains_df)),
            "unique_accessions": len(dom_unique_accs),
            "accessions_in_ecod_domains": len(dom_accs_in_ecod),
            "unique_ecs": len(dom_ecs),
            "sim_ecs_in_domains_csv": len(sim_ecs & dom_ecs),
        },
        "ecod_database": {
            "total_domain_assignments": ecod_rows,
            "unique_uniprot_accessions": len(ecod_index.accessions),
            "unique_f_ids": len(ecod_fids),
            "multi_segment_domain_rows": ecod_multi_segment,
            "multi_segment_pct": round(100.0 * ecod_multi_segment / max(ecod_rows, 1), 2),
            "hierarchy_table_counts": {
                "f_groups": len(hier_raw.get("f_groups", {})),
                "t_groups": len(hier_raw.get("t_groups", {})),
                "h_groups": len(hier_raw.get("h_groups", {})),
                "x_groups": len(hier_raw.get("x_groups", {})),
            },
            "hierarchy_resolution_across_all_rows": {
                "exact_f_group_rows": hier_exact_f,
                "exact_f_group_pct": round(100.0 * hier_exact_f / max(ecod_rows, 1), 4),
                "t_group_fallback_rows": hier_t_fallback,
                "t_group_fallback_pct": round(100.0 * hier_t_fallback / max(ecod_rows, 1), 4),
                "h_group_fallback_rows": hier_h_fallback,
                "x_group_fallback_rows": hier_x_fallback,
                "unresolved_rows": hier_unresolved,
                "resolved_at_t_or_f_pct": round(100.0 * (hier_exact_f + hier_t_fallback) / max(ecod_rows, 1), 4),
            },
        },
        "live_audit": {
            "status": "not_run_offline",
            "command": "python scripts/analyze_model_reliability.py --fetch-live",
        },
    }
    return summary


def _fetch_single_accession_live(
    acc: str,
    ecod_index: EcodIndex,
    timeout: float = 10.0,
) -> Dict[str, Any]:
    """Fetch AlphaFold pLDDT summary + UniProt reviewed/PDB status for one accession."""
    sess = requests.Session()
    sess.headers.update({"Accept": "application/json", "User-Agent": "NEBULA-ReliabilityAudit/1.0"})

    result: Dict[str, Any] = {
        "accession": acc,
        "afdb_found": False,
        "global_plddt": None,
        "mean_residue_plddt": None,
        "frac_residues_lt70": None,
        "frac_residues_lt50": None,
        "domain_mean_plddts": [],
        "uniprot_found": False,
        "reviewed": None,
        "pdb_count_le5a": 0,
        "best_pdb_resolution": None,
        "largest_pdb_chain_count": None,
    }

    # 1. AlphaFold DB prediction metadata + residue pLDDT JSON
    try:
        r = sess.get(f"https://alphafold.ebi.ac.uk/api/prediction/{acc}", timeout=timeout)
        if r.status_code == 200:
            arr = r.json()
            if isinstance(arr, list) and arr:
                entry = arr[0]
                result["afdb_found"] = True
                if entry.get("globalMetricValue") is not None:
                    result["global_plddt"] = float(entry["globalMetricValue"])
                plddt_url = entry.get("plddtDocUrl")
                if plddt_url:
                    rp = sess.get(plddt_url, timeout=timeout)
                    if rp.status_code == 200:
                        pdata = rp.json()
                        scores = pdata.get("confidenceScore") or []
                        res_nums = pdata.get("residueNumber") or []
                        valid = [float(s) for s in scores if isinstance(s, (int, float))]
                        if valid:
                            result["mean_residue_plddt"] = sum(valid) / len(valid)
                            result["frac_residues_lt70"] = sum(1 for s in valid if s < 70.0) / len(valid)
                            result["frac_residues_lt50"] = sum(1 for s in valid if s < 50.0) / len(valid)

                            # Compute per-domain pLDDT if ECOD domains exist
                            if len(res_nums) == len(scores):
                                by_res = {int(rn): float(sc) for rn, sc in zip(res_nums, scores) if isinstance(sc, (int, float))}
                                for dom in ecod_index.get_domains_for_accession(acc):
                                    seen_r: Set[int] = set()
                                    dom_vals: List[float] = []
                                    for rng in dom.ranges:
                                        for pos in range(rng.start, rng.end + 1):
                                            if pos not in seen_r and pos in by_res:
                                                seen_r.add(pos)
                                                dom_vals.append(by_res[pos])
                                    if dom_vals:
                                        result["domain_mean_plddts"].append(sum(dom_vals) / len(dom_vals))
    except Exception:
        pass

    # 2. UniProtKB entry (reviewed flag + PDB xrefs <= 5.0 A)
    try:
        ru = sess.get(f"https://rest.uniprot.org/uniprotkb/{acc}.json", timeout=timeout)
        if ru.status_code == 200:
            u = ru.json()
            result["uniprot_found"] = True
            etype = str(u.get("entryType") or "").lower()
            result["reviewed"] = "reviewed" in etype and "unreviewed" not in etype
            qualifying_pdbs = []
            for xref in u.get("uniProtKBCrossReferences") or []:
                if xref.get("database") != "PDB":
                    continue
                props = {p["key"]: p.get("value", "") for p in xref.get("properties") or []}
                res_str = props.get("Resolution", "-")
                chains_str = props.get("Chains", "")
                try:
                    res_val = float(res_str.replace("A", "").replace("Å", "").strip())
                except ValueError:
                    continue
                if res_val > 5.0:
                    continue
                chain_letters = [c.strip() for c in chains_str.split("=", 1)[0].split("/") if c.strip()]
                chain_count = max(1, len(chain_letters))
                qualifying_pdbs.append((chain_count, res_val))
            result["pdb_count_le5a"] = len(qualifying_pdbs)
            if qualifying_pdbs:
                result["best_pdb_resolution"] = min(rv for _, rv in qualifying_pdbs)
                result["largest_pdb_chain_count"] = max(cc for cc, _ in qualifying_pdbs)
    except Exception:
        pass

    return result


def run_live_audit(limit: Optional[int], workers: int, seed: int, timeout: float) -> Dict[str, Any]:
    domains_df = pd.read_csv(DATA_DIR / "domains.csv")
    with open(DATA_DIR / "gene_mapper.json", "r", encoding="utf-8") as fh:
        gene_mapper: Dict[str, List[str]] = json.load(fh)
    ecod_index = EcodIndex(
        ecod_csv_path=DATA_DIR / "ecod_domains.csv",
        domain_df=domains_df,
        hierarchy_path=DATA_DIR / "ecod_hierarchy.json",
    )

    all_accs = sorted({acc.strip() for accs in gene_mapper.values() for acc in accs if str(acc).strip()})
    if limit is not None and limit < len(all_accs):
        rng = random.Random(seed)
        target_accs = sorted(rng.sample(all_accs, limit))
        sampling_mode = f"random_sample_n={limit}_seed={seed}"
    else:
        target_accs = all_accs
        sampling_mode = f"full_cohort_n={len(all_accs)}"

    t0 = time.monotonic()
    records: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_fetch_single_accession_live, acc, ecod_index, timeout): acc for acc in target_accs}
        for i, fut in enumerate(as_completed(futs), 1):
            records.append(fut.result())
            if i % 250 == 0 or i == len(target_accs):
                print(f"  Live audit progress: {i}/{len(target_accs)} ({time.monotonic() - t0:.1f}s)")

    af_found = [r for r in records if r["afdb_found"]]
    plddt_vals = [
        r["mean_residue_plddt"] if r["mean_residue_plddt"] is not None else r["global_plddt"]
        for r in af_found
        if (r["mean_residue_plddt"] is not None or r["global_plddt"] is not None)
    ]
    uniprot_found = [r for r in records if r["uniprot_found"]]
    reviewed_cnt = sum(1 for r in uniprot_found if r["reviewed"] is True)
    trembl_cnt = sum(1 for r in uniprot_found if r["reviewed"] is False)
    with_pdb = [r for r in uniprot_found if r["pdb_count_le5a"] > 0]
    lt70 = [v for v in plddt_vals if v < 70.0]
    lt50 = [v for v in plddt_vals if v < 50.0]
    all_dom_plddts = [d for r in af_found for d in r["domain_mean_plddts"]]

    unreliable_with_pdb = sum(
        1 for r in records
        if r["pdb_count_le5a"] > 0
        and ((r["mean_residue_plddt"] or r["global_plddt"] or 100.0) < 70.0)
    )

    return {
        "status": "completed",
        "sampling_mode": sampling_mode,
        "queried_accessions": len(records),
        "elapsed_seconds": round(time.monotonic() - t0, 2),
        "uniprot_resolved": len(uniprot_found),
        "reviewed_swissprot_count": reviewed_cnt,
        "reviewed_swissprot_pct": round(100.0 * reviewed_cnt / max(len(uniprot_found), 1), 2),
        "unreviewed_trembl_count": trembl_cnt,
        "pdb_covered_le5a_count": len(with_pdb),
        "pdb_covered_le5a_pct": round(100.0 * len(with_pdb) / max(len(uniprot_found), 1), 2),
        "afdb_resolved_count": len(af_found),
        "afdb_with_plddt_count": len(plddt_vals),
        "mean_protein_plddt": round(statistics.mean(plddt_vals), 2) if plddt_vals else None,
        "median_protein_plddt": round(statistics.median(plddt_vals), 2) if plddt_vals else None,
        "proteins_plddt_lt70_count": len(lt70),
        "proteins_plddt_lt70_pct": round(100.0 * len(lt70) / max(len(plddt_vals), 1), 2) if plddt_vals else None,
        "proteins_plddt_lt50_count": len(lt50),
        "proteins_plddt_lt50_pct": round(100.0 * len(lt50) / max(len(plddt_vals), 1), 2) if plddt_vals else None,
        "ecod_domains_evaluated": len(all_dom_plddts),
        "ecod_domains_plddt_lt70_pct": round(
            100.0 * sum(1 for v in all_dom_plddts if v < 70.0) / max(len(all_dom_plddts), 1), 2
        ) if all_dom_plddts else None,
        "unreliable_af_with_experimental_pdb_count": unreliable_with_pdb,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze NEBULA protein & structural model reliability")
    parser.add_argument("--fetch-live", action="store_true", help="Query live AlphaFold DB and UniProt APIs")
    parser.add_argument("--limit", type=int, default=None, help="Optional accession sample size in --fetch-live mode")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent HTTP workers in --fetch-live mode")
    parser.add_argument("--seed", type=int, default=42, help="Random seed when --limit is used")
    parser.add_argument("--timeout", type=float, default=10.0, help="HTTP timeout in seconds for live mode")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    summary = compute_offline_summary()

    if args.fetch_live:
        print("Running live AlphaFold DB & UniProtKB reliability audit...")
        summary["live_audit"] = run_live_audit(
            limit=args.limit,
            workers=args.workers,
            seed=args.seed,
            timeout=args.timeout,
        )

    out_path = OUT_DIR / "model_reliability_summary.json"
    out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    sim = summary["simulations_ec"]
    gm = summary["gene_mapper"]
    idx = summary["ec_protein_index_combined"]
    ecod = summary["ecod_database"]
    print(f"Wrote {out_path}")
    print(f"  Simulation ECs:          {sim['unique_ecs']:,}")
    print(f"  gene_mapper ECs:         {gm['sim_ecs_covered']:,} / {sim['unique_ecs']:,} ({gm['sim_ecs_coverage_pct']}%)")
    print(f"  EcProteinIndex ECs:      {idx['sim_ecs_covered_locally']:,} / {sim['unique_ecs']:,} ({idx['sim_ecs_coverage_pct']}%)")
    print(f"  Orphan ECs (live only):  {idx['orphan_ecs_requiring_live_uniprot_fallback']:,} ({idx['orphan_ecs_pct']}%)")
    print(f"  gene_mapper accessions:  {gm['unique_accessions']:,} ({gm['accessions_with_ecod']:,} in ECOD, {gm['accessions_with_ecod_pct']}%)")
    print(f"  ECOD assignments:        {ecod['total_domain_assignments']:,} across {ecod['unique_uniprot_accessions']:,} accessions")
    print(f"  ECOD T/F resolution:     {ecod['hierarchy_resolution_across_all_rows']['resolved_at_t_or_f_pct']}%")
    if args.fetch_live:
        la = summary["live_audit"]
        print(f"  Live AFDB pLDDT < 70:    {la['proteins_plddt_lt70_pct']}% | < 50: {la['proteins_plddt_lt50_pct']}% | PDB <=5A: {la['pdb_covered_le5a_pct']}%")


if __name__ == "__main__":
    main()
