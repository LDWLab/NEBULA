"""Build an expanded, tiered, ECOD-aware backend/data/gene_mapper.json covering
the 3,870 unique EC numbers in backend/data/simulations.csv.

Output schema remains 100% backwards-compatible:
    { "<ec>:<organism_code>": ["<accession>", ...], ... }

Selection strategy per EC (deterministic, deduplicated, capped at MAX_PER_EC=12):
  - Prioritizes entries that are BOTH reviewed (Swiss-Prot) and present in
    backend/data/ecod_domains.csv (so ECOD domains, active/binding sites, and
    AlphaFold 3D structures all load immediately).
  - Keeps NEBULA's core three organisms across all three domains of life first:
      eco (E. coli K-12), hsa (Human), mja (M. jannaschii),
    followed by a curated panel of model organisms across Bacteria, Archaea,
    and Eukarya, then diverse reviewed Swiss-Prot species, and finally
    AlphaFold-backed UniProtKB/TrEMBL representatives for ECs that have no
    reviewed Swiss-Prot entry yet.

Usage:
  python scripts/build_gene_mapper.py \
    --sprot-files path/to/uniprot_sprot_ec*.tsv.gz \
    --trembl-files path/to/uniprot_trembl_supplements.tsv.gz
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import subprocess
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "backend" / "data"

EC_RE = re.compile(r"\b(\d+\.\d+\.\d+\.\d+)\b")

# Canonical NCBI TaxID -> KEGG organism code (prevents strain aliases like
# 'ecj' overriding 'eco' or 'dosa' overriding 'osa' in UniProt xref_kegg).
TAXID_TO_KEGG: Dict[str, str] = {
    # Tier 0: NEBULA core trio (Bacteria, Eukarya, Archaea)
    "83333": "eco",   # Escherichia coli K-12
    "9606": "hsa",    # Homo sapiens
    "243232": "mja",  # Methanocaldococcus jannaschii
    # Tier 1: Expanded model organisms (Eukarya)
    "559292": "sce",  # Saccharomyces cerevisiae S288c
    "4932": "sce",    # Saccharomyces cerevisiae
    "3702": "ath",    # Arabidopsis thaliana
    "284812": "spo",  # Schizosaccharomyces pombe
    "10090": "mmu",   # Mus musculus
    "10116": "rno",   # Rattus norvegicus
    "7227": "dme",    # Drosophila melanogaster
    "6239": "cel",    # Caenorhabditis elegans
    "44689": "ddi",   # Dictyostelium discoideum
    "7955": "dre",    # Danio rerio
    "39947": "osa",   # Oryza sativa subsp. japonica
    "237561": "cal",  # Candida albicans
    "4577": "zma",    # Zea mays
    "3847": "gmx",    # Glycine max
    "3055": "cre",    # Chlamydomonas reinhardtii
    "36329": "pfa",   # Plasmodium falciparum
    # Tier 1: Expanded model organisms (Bacteria)
    "224308": "bsu",  # Bacillus subtilis 168
    "83332": "mtu",   # Mycobacterium tuberculosis H37Rv
    "208964": "pae",  # Pseudomonas aeruginosa PAO1
    "99287": "stm",   # Salmonella typhimurium LT2
    "1111708": "syn", # Synechocystis sp. PCC 6803
    "1148": "syn",    # Synechocystis sp. PCC 6803
    "71421": "hin",   # Haemophilus influenzae
    "93061": "sau",   # Staphylococcus aureus NCTC 8325
    "85962": "hpy",   # Helicobacter pylori 26695
    "192222": "cje",  # Campylobacter jejuni
    "171101": "spr",  # Streptococcus pneumoniae R6
    "242231": "ngo",  # Neisseria gonorrhoeae
    "300267": "sdy",  # Shigella dysenteriae
    "272631": "mle",  # Mycobacterium leprae
    "272562": "cac",  # Clostridium acetobutylicum
    "243277": "vch",  # Vibrio cholerae
    "264203": "zmo",  # Zymomonas mobilis
    # Tier 1: Expanded model organisms (Archaea)
    "188937": "mac",  # Methanosarcina acetivorans
    "192952": "mma",  # Methanosarcina mazei
    "273057": "sso",  # Saccharolobus solfataricus
    "186497": "pfu",  # Pyrococcus furiosus
    "64091": "hal",   # Halobacterium salinarum
    "224325": "afu",  # Archaeoglobus fulgidus
    "187420": "mth",  # Methanothermobacter thermautotrophicus
}

CORE_ORGS = ["eco", "hsa", "mja"]
CORE_ORG_RANK = {org: i for i, org in enumerate(CORE_ORGS)}

TIER1_ORGS = [
    # Balanced across Eukarya, Bacteria, Archaea (high ECOD coverage first)
    "sce", "ath", "bsu", "mtu", "pae", "syn", "spo", "stm",
    "mmu", "rno", "dme", "cel", "ddi", "dre", "osa",
    "mac", "mma", "sso", "pfu", "afu", "hal", "mth",
    "hin", "sau", "hpy", "cje", "cal", "spr", "ngo", "sdy",
    "cac", "vch", "zmo", "cre", "zma", "gmx", "mle", "pfa",
]
TIER1_ORG_RANK = {org: i for i, org in enumerate(TIER1_ORGS)}

# Map common organism_name substrings in domains.csv -> KEGG code
DOMAIN_ORG_HINTS: List[Tuple[str, str]] = [
    ("Escherichia coli", "eco"),
    ("Homo sapiens", "hsa"),
    ("Methanocaldococcus jannaschii", "mja"),
    ("Arabidopsis thaliana", "ath"),
    ("Saccharomyces cerevisiae", "sce"),
    ("Schizosaccharomyces pombe", "spo"),
    ("Mus musculus", "mmu"),
    ("Rattus norvegicus", "rno"),
    ("Oryza sativa", "osa"),
    ("Drosophila melanogaster", "dme"),
    ("Caenorhabditis elegans", "cel"),
    ("Salmonella typhimurium", "stm"),
    ("Mycobacterium tuberculosis", "mtu"),
    ("Danio rerio", "dre"),
    ("Dictyostelium discoideum", "ddi"),
    ("Pseudomonas aeruginosa", "pae"),
    ("Bacillus subtilis", "bsu"),
    ("Staphylococcus aureus", "sau"),
    ("Helicobacter pylori", "hpy"),
    ("Campylobacter jejuni", "cje"),
    ("Candida albicans", "cal"),
    ("Haemophilus influenzae", "hin"),
    ("Zea mays", "zma"),
    ("Glycine max", "gmx"),
]

MAX_PER_EC = 12
MAX_PER_CORE_ORG = 3


@dataclass
class Candidate:
    accession: str
    org_code: str
    reviewed: bool = False
    in_ecod: bool = False
    has_afdb: bool = False
    in_legacy: bool = False

    def quality_tier(self) -> int:
        if self.reviewed and self.in_ecod:
            return 0
        if self.reviewed and self.has_afdb:
            return 1
        if self.in_ecod:
            return 2
        if self.reviewed:
            return 3
        if self.has_afdb:
            return 4
        return 5

    def org_tier_and_rank(self) -> Tuple[int, int]:
        if self.org_code in CORE_ORG_RANK:
            return (0, CORE_ORG_RANK[self.org_code])
        if self.org_code in TIER1_ORG_RANK:
            return (1, TIER1_ORG_RANK[self.org_code])
        return (2, 0)

    def sort_key(self) -> Tuple:
        org_tier, org_rank = self.org_tier_and_rank()
        return (
            self.quality_tier(),
            org_tier,
            org_rank,
            0 if len(self.accession) == 6 else 1,
            0 if self.in_legacy else 1,
            self.org_code,
            self.accession,
        )


def resolve_org_code(taxid: str, kegg_xref: str, entry_name: str) -> str:
    taxid = (taxid or "").strip()
    if taxid in TAXID_TO_KEGG:
        return TAXID_TO_KEGG[taxid]

    if kegg_xref:
        codes = []
        for token in kegg_xref.split(";"):
            token = token.strip()
            if ":" in token:
                code = token.split(":", 1)[0].strip().lower()
                # Real KEGG organism codes are 3-4 letters (exclude 2-letter 'ag'/'vg' prefixes)
                if re.match(r"^[a-z]{3,5}$", code):
                    codes.append(code)
        if codes:
            # Prefer core/tier1 codes if present, else shortest (3-letter KEGG code over 4-letter strain code)
            for c in codes:
                if c in CORE_ORG_RANK or c in TIER1_ORG_RANK:
                    return c
            codes.sort(key=lambda c: (len(c), c))
            return codes[0]

    if entry_name and "_" in entry_name:
        suffix = entry_name.rsplit("_", 1)[-1].strip().lower()
        if re.match(r"^[a-z0-9]{2,8}$", suffix):
            return suffix

    return "other"


def resolve_domain_org_code(organism_name: str) -> str:
    org = (organism_name or "").strip()
    for prefix, code in DOMAIN_ORG_HINTS:
        if prefix in org:
            return code
    return "other"


def open_text_maybe_gz(path: Path):
    if path.suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8")
    return open(path, "r", encoding="utf-8")


def load_seed_mapper(seed_path: Optional[Path]) -> Dict[str, List[str]]:
    if seed_path and seed_path.exists():
        return json.loads(seed_path.read_text(encoding="utf-8"))
    # Read committed HEAD version so rebuilds are deterministic and idempotent
    try:
        raw = subprocess.check_output(
            ["git", "show", "HEAD:backend/data/gene_mapper.json"],
            cwd=REPO_ROOT,
        )
        return json.loads(raw.decode("utf-8"))
    except Exception:
        cur = DATA_DIR / "gene_mapper.json"
        return json.loads(cur.read_text(encoding="utf-8")) if cur.exists() else {}


def add_candidate(
    pool: Dict[str, Dict[str, Candidate]],
    ec: str,
    acc: str,
    org_code: str,
    reviewed: bool,
    in_ecod: bool,
    has_afdb: bool,
    in_legacy: bool = False,
) -> None:
    acc = acc.strip().upper()
    if not acc:
        return
    ec_pool = pool[ec]
    existing = ec_pool.get(acc)
    if existing is None:
        ec_pool[acc] = Candidate(
            accession=acc,
            org_code=org_code,
            reviewed=reviewed,
            in_ecod=in_ecod,
            has_afdb=has_afdb or in_ecod,
            in_legacy=in_legacy,
        )
    else:
        existing.reviewed = existing.reviewed or reviewed
        existing.in_ecod = existing.in_ecod or in_ecod
        existing.has_afdb = existing.has_afdb or has_afdb or in_ecod
        existing.in_legacy = existing.in_legacy or in_legacy
        # Upgrade generic org code to specific KEGG code if available
        if existing.org_code == "other" and org_code != "other":
            existing.org_code = org_code
        elif org_code in CORE_ORG_RANK and existing.org_code not in CORE_ORG_RANK:
            existing.org_code = org_code


def select_for_ec(candidates: List[Candidate], max_per_ec: int = MAX_PER_EC) -> List[Candidate]:
    if not candidates:
        return []

    ranked = sorted(candidates, key=lambda c: c.sort_key())
    selected: List[Candidate] = []
    seen_acc: Set[str] = set()
    org_counts: Counter = Counter()

    def try_add(cand: Candidate) -> bool:
        if len(selected) >= max_per_ec or cand.accession in seen_acc:
            return False
        selected.append(cand)
        seen_acc.add(cand.accession)
        org_counts[cand.org_code] += 1
        return True

    # Pass 1: Guarantee best representative for each core organism (eco, hsa, mja)
    # when that core organism has a reviewed or ECOD-backed entry (or is the only entry).
    for core_org in CORE_ORGS:
        core_cands = [c for c in ranked if c.org_code == core_org]
        if not core_cands:
            continue
        best = core_cands[0]
        if best.quality_tier() <= 3 or all(c.quality_tier() > 3 for c in ranked):
            try_add(best)

    # Pass 2: Ensure at least one ECOD-backed entry if available anywhere for this EC
    # (critical when core/reviewed entries lack ECOD but another organism has ECOD domains).
    if not any(c.in_ecod for c in selected):
        ecod_cands = [c for c in ranked if c.in_ecod and c.accession not in seen_acc]
        if ecod_cands:
            try_add(ecod_cands[0])

    # Pass 3: Maximize organism diversity across highest-quality candidates (1 per org)
    for cand in ranked:
        if len(selected) >= max_per_ec:
            break
        if org_counts[cand.org_code] == 0:
            try_add(cand)

    # Pass 4: Add useful paralogs/isozymes for core organisms (up to MAX_PER_CORE_ORG)
    # preferring reviewed or ECOD-backed paralogs (avoids TrEMBL fragment spam).
    for cand in ranked:
        if len(selected) >= max_per_ec:
            break
        if cand.org_code in CORE_ORG_RANK and org_counts[cand.org_code] < MAX_PER_CORE_ORG:
            if cand.reviewed or cand.in_ecod:
                try_add(cand)

    # Pass 5: Fill remaining slots up to max_per_ec (at most 2 per non-core org)
    for cand in ranked:
        if len(selected) >= max_per_ec:
            break
        cap = MAX_PER_CORE_ORG if cand.org_code in CORE_ORG_RANK else 2
        if org_counts[cand.org_code] < cap:
            try_add(cand)

    # Final ordering: best quality & organism tier first so accessions[0] is optimal!
    selected.sort(key=lambda c: c.sort_key())
    return selected


def main() -> None:
    parser = argparse.ArgumentParser(description="Build expanded tiered gene_mapper.json")
    parser.add_argument("--sprot-files", nargs="+", type=Path, required=True)
    parser.add_argument("--trembl-files", nargs="*", type=Path, default=[])
    parser.add_argument("--seed-mapper", type=Path, default=None)
    parser.add_argument("--max-per-ec", type=int, default=MAX_PER_EC)
    parser.add_argument("--out", type=Path, default=DATA_DIR / "gene_mapper.json")
    args = parser.parse_args()

    # 1. Load target ECs from simulations.csv
    sim_ecs: Set[str] = set()
    with open(DATA_DIR / "simulations.csv", "r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            val = (row.get("ec_list") or "").strip()
            if val:
                for e in val.split(","):
                    e = e.strip()
                    if e:
                        sim_ecs.add(e)
    print(f"Target ECs in simulations.csv: {len(sim_ecs):,}")

    # 2. Load ECOD accession set (410,427 accessions)
    ecod_accs: Set[str] = set()
    with open(DATA_DIR / "ecod_domains.csv", "r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            uid = (row.get("uniprot_id") or "").strip().upper()
            if uid:
                ecod_accs.add(uid)
    print(f"Unique accessions in ecod_domains.csv: {len(ecod_accs):,}")

    pool: Dict[str, Dict[str, Candidate]] = defaultdict(dict)

    # 3. Ingest UniProt Swiss-Prot files
    sprot_rows = 0
    for p in args.sprot_files:
        with open_text_maybe_gz(p) as fh:
            header = fh.readline()
            for line in fh:
                parts = line.rstrip("\r\n").split("\t")
                if len(parts) < 7:
                    continue
                acc, entry_name, ec_col, taxid, _org_name, kegg, afdb = parts[:7]
                ecs = [e for e in EC_RE.findall(ec_col) if e in sim_ecs]
                if not ecs:
                    continue
                sprot_rows += 1
                org_code = resolve_org_code(taxid, kegg, entry_name)
                in_ecod = acc.upper() in ecod_accs
                has_afdb = bool(afdb.strip()) or in_ecod
                for ec in ecs:
                    add_candidate(pool, ec, acc, org_code, reviewed=True, in_ecod=in_ecod, has_afdb=has_afdb)
    print(f"Ingested {sprot_rows:,} matching Swiss-Prot rows")

    # 4. Ingest UniProt TrEMBL supplement files (for non-Swiss-Prot ECs & ECOD boosts)
    trembl_rows = 0
    for p in args.trembl_files:
        if not p.exists():
            continue
        with open_text_maybe_gz(p) as fh:
            header = fh.readline()
            for line in fh:
                parts = line.rstrip("\r\n").split("\t")
                if len(parts) < 7:
                    continue
                acc, entry_name, ec_col, taxid, _org_name, kegg, afdb = parts[:7]
                rev_col = parts[7].strip().lower() if len(parts) >= 8 else ""
                reviewed = rev_col == "reviewed"
                ecs = [e for e in EC_RE.findall(ec_col) if e in sim_ecs]
                if not ecs:
                    continue
                trembl_rows += 1
                org_code = resolve_org_code(taxid, kegg, entry_name)
                in_ecod = acc.upper() in ecod_accs
                has_afdb = bool(afdb.strip()) or in_ecod
                for ec in ecs:
                    add_candidate(pool, ec, acc, org_code, reviewed=reviewed, in_ecod=in_ecod, has_afdb=has_afdb)
    print(f"Ingested {trembl_rows:,} matching TrEMBL supplement rows")

    # 5. Ingest local domains.csv (100% ECOD-backed curated entries)
    dom_added = 0
    domains_csv = DATA_DIR / "domains.csv"
    if domains_csv.exists():
        with open(domains_csv, "r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                acc = (row.get("accession") or "").strip().upper()
                ec_str = (row.get("ec") or "").strip()
                if not acc or not ec_str:
                    continue
                ecs = [e for e in EC_RE.findall(ec_str) if e in sim_ecs]
                if not ecs:
                    continue
                org_code = resolve_domain_org_code(row.get("organism_name", ""))
                in_ecod = acc in ecod_accs
                for ec in ecs:
                    add_candidate(pool, ec, acc, org_code, reviewed=True, in_ecod=in_ecod, has_afdb=True)
                    dom_added += 1
    print(f"Ingested {dom_added:,} domains.csv EC-accession links")

    # 6. Merge seed/legacy gene_mapper.json (preserves KEGG eco/hsa/mja links;
    # drops legacy non-ECOD 10-char TrEMBL fragments only when better entries exist)
    legacy = load_seed_mapper(args.seed_mapper)
    legacy_ecs = set()
    for key, accs in legacy.items():
        if ":" not in key:
            continue
        ec, org = key.split(":", 1)
        if ec not in sim_ecs:
            continue
        legacy_ecs.add(ec)
        for acc in accs:
            acc = acc.strip().upper()
            in_ecod = acc in ecod_accs
            # Only add legacy entries not already known as reviewed/TrEMBL, or mark in_legacy
            add_candidate(pool, ec, acc, org, reviewed=False, in_ecod=in_ecod, has_afdb=in_ecod, in_legacy=True)
    print(f"Merged legacy gene_mapper.json ({len(legacy_ecs):,} ECs)")

    # 7. Select top candidates per EC and emit ordered EC:org -> [accessions]
    output: Dict[str, List[str]] = {}
    stats = Counter()
    org_counter = Counter()
    all_selected_accs: Set[str] = set()
    ec_with_ecod = 0
    ec_first_ecod = 0
    ec_with_reviewed = 0
    ec_with_afdb = 0

    for ec in sorted(sim_ecs):
        cands = list(pool.get(ec, {}).values())
        chosen = select_for_ec(cands, max_per_ec=args.max_per_ec)
        if not chosen:
            stats["uncovered_ecs"] += 1
            continue
        stats["covered_ecs"] += 1
        if chosen[0].in_ecod:
            ec_first_ecod += 1
        if any(c.in_ecod for c in chosen):
            ec_with_ecod += 1
        if any(c.reviewed for c in chosen):
            ec_with_reviewed += 1
        if any(c.has_afdb for c in chosen):
            ec_with_afdb += 1

        # Group by org_code preserving the priority order of first appearance!
        by_org: Dict[str, List[str]] = {}
        for c in chosen:
            by_org.setdefault(c.org_code, []).append(c.accession)
            org_counter[c.org_code] += 1
            all_selected_accs.add(c.accession)

        for org_code, accs in by_org.items():
            output[f"{ec}:{org_code}"] = accs

    # Verify zero regression on legacy ECs
    new_ecs = {k.split(":", 1)[0] for k in output}
    lost_legacy = legacy_ecs - new_ecs
    if lost_legacy:
        raise RuntimeError(f"Regression: lost {len(lost_legacy)} legacy ECs: {sorted(lost_legacy)[:10]}")

    args.out.write_text(json.dumps(output, indent=2), encoding="utf-8")
    size_kb = args.out.stat().st_size / 1024

    total = len(sim_ecs)
    cov = stats["covered_ecs"]
    print(f"\n=== Expanded gene_mapper.json Summary ===")
    print(f"EC coverage:                {cov:,} / {total:,} ({100*cov/total:.2f}%)  [was {len(legacy_ecs):,} / {total:,} ({100*len(legacy_ecs)/total:.1f}%)]")
    print(f"  with >=1 reviewed entry:  {ec_with_reviewed:,} / {total:,} ({100*ec_with_reviewed/total:.2f}%)")
    print(f"  with >=1 AlphaFold entry: {ec_with_afdb:,} / {total:,} ({100*ec_with_afdb/total:.2f}%)")
    print(f"  with >=1 ECOD entry:      {ec_with_ecod:,} / {total:,} ({100*ec_with_ecod/total:.2f}%)")
    print(f"  with FIRST acc in ECOD:   {ec_first_ecod:,} / {cov:,} ({100*ec_first_ecod/max(cov,1):.2f}%)")
    print(f"Still uncovered ECs:        {stats['uncovered_ecs']:,}")
    print(f"Total EC:org keys:          {len(output):,}")
    print(f"Unique accessions:          {len(all_selected_accs):,}")
    print(f"Unique organism codes:      {len(org_counter):,}")
    print(f"Top 15 organism codes:      {dict(org_counter.most_common(15))}")
    print(f"File size:                  {size_kb:.1f} KB -> {args.out}")


if __name__ == "__main__":
    main()
