"""Build backend/data/ecod_hierarchy.json and restore canonical numeric ECOD IDs
in backend/data/ecod_domains.csv.

Why:
  Commit 4a8f9ff replaced numeric ECOD family IDs in backend/data/ecod_domains.csv
  with dot-joined descriptive names ONLY for the 844 families present in domains.csv,
  and prepended "0." to the other 12,049 families (420,066 / 733,875 rows = 57.2%).
  As a result, over half of ECOD domains displayed raw numbers (A: 0, X: 2003, ...)
  and 78% lacked their numeric family_id badge.

This script:
  1. Restores the exact canonical numeric f_id column for all 733,875 rows of
     backend/data/ecod_domains.csv from commit d605789 (verified row-for-row
     identical on uniprot_id, source_id, domain_id, range).
  2. Parses official ECOD domain definition tables (e.g. ecod.latest.F40.domains.txt)
     plus backend/data/domains.csv to build a compact hierarchical lookup table
     backend/data/ecod_hierarchy.json with f_groups, t_groups, h_groups, and x_groups.

Usage:
  python scripts/build_ecod_hierarchy.py --ecod-files path/to/ecod.latest.F40.domains.txt
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import subprocess
from pathlib import Path
from typing import Dict, List

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "backend" / "data"
NUMERIC_FID_RE = re.compile(r"^\d+\.\d+\.\d+\.(?:\d+|-)$")


def parse_ecod_distribution_file(
    path: Path,
    f_groups: Dict[str, List[str]],
    t_groups: Dict[str, List[str]],
    h_groups: Dict[str, List[str]],
    x_groups: Dict[str, List[str]],
) -> int:
    """Parse an official ECOD domains.txt file by header column names and merge A/X/H/T/F."""
    added = 0
    col_idx: Dict[str, int] = {}
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if not line:
                continue
            stripped = line.rstrip("\r\n")
            if stripped.startswith("#"):
                cand = stripped.lstrip("#").split("\t")
                if "f_id" in cand and ("architecture_name" in cand or "a_name" in cand):
                    col_idx = {name.strip(): i for i, name in enumerate(cand)}
                continue

            parts = stripped.split("\t")
            if not col_idx:
                if "f_id" in parts and ("architecture_name" in parts or "a_name" in parts):
                    col_idx = {name.strip(): i for i, name in enumerate(parts)}
                    continue
                return 0

            i_f_id = col_idx.get("f_id")
            i_a = col_idx.get("architecture_name", col_idx.get("a_name"))
            i_x = col_idx.get("x_name")
            i_h = col_idx.get("h_name")
            i_t = col_idx.get("t_name")
            i_f = col_idx.get("f_name")
            if None in (i_f_id, i_a, i_x, i_h, i_t, i_f):
                return 0
            needed_len = max(i_f_id, i_a, i_x, i_h, i_t, i_f) + 1
            if len(parts) < needed_len:
                continue

            f_id = parts[i_f_id].strip()
            a_name = parts[i_a].strip() or "N/A"
            x_name = parts[i_x].strip() or "N/A"
            h_name = parts[i_h].strip() or "N/A"
            t_name = parts[i_t].strip() or "N/A"
            f_name = parts[i_f].strip() or "N/A"
            if not f_id:
                continue

            segs = f_id.split(".")
            if len(segs) >= 4 and segs[3] != "-":
                if f_id not in f_groups:
                    f_groups[f_id] = [a_name, x_name, h_name, t_name, f_name]
                    added += 1
            if len(segs) >= 3:
                t_id = ".".join(segs[:3])
                if t_id not in t_groups:
                    t_groups[t_id] = [a_name, x_name, h_name, t_name]
            if len(segs) >= 2:
                h_id = ".".join(segs[:2])
                if h_id not in h_groups:
                    h_groups[h_id] = [a_name, x_name, h_name]
            if len(segs) >= 1 and segs[0]:
                x_id = segs[0]
                if x_id not in x_groups:
                    x_groups[x_id] = [a_name, x_name]
    return added


def merge_domains_csv(
    domains_csv: Path,
    f_groups: Dict[str, List[str]],
    t_groups: Dict[str, List[str]],
    h_groups: Dict[str, List[str]],
    x_groups: Dict[str, List[str]],
) -> int:
    """Merge A/X/H/T/F names from backend/data/domains.csv as a fallback."""
    if not domains_csv.exists():
        return 0
    added = 0
    with open(domains_csv, "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            fid = (row.get("f_id") or "").strip()
            tid = (row.get("t_id") or "").strip()
            a_name = (row.get("A") or "").strip() or "N/A"
            x_name = (row.get("X") or "").strip() or "N/A"
            h_name = (row.get("H") or "").strip() or "N/A"
            t_name = (row.get("T") or "").strip() or "N/A"
            f_name = (row.get("F") or "").strip() or "N/A"

            if fid and fid not in f_groups:
                f_groups[fid] = [a_name, x_name, h_name, t_name, f_name]
                added += 1
            if tid and tid not in t_groups:
                t_groups[tid] = [a_name, x_name, h_name, t_name]
            segs = (fid or tid).split(".")
            if len(segs) >= 2:
                h_id = ".".join(segs[:2])
                if h_id not in h_groups:
                    h_groups[h_id] = [a_name, x_name, h_name]
            if len(segs) >= 1 and segs[0]:
                if segs[0] not in x_groups:
                    x_groups[segs[0]] = [a_name, x_name]
    return added


def read_fids_from_ecod_csv(ecod_csv: Path) -> List[str]:
    fids: List[str] = []
    with open(ecod_csv, "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            fids.append((row.get("f_id") or "").strip())
    return fids


def restore_numeric_ecod_csv(ecod_csv: Path, git_rev: str = "d605789") -> List[str]:
    """Restore canonical numeric f_id column in ecod_domains.csv from git history
    after verifying row-for-row identity on uniprot_id, source_id, domain_id, range.
    """
    fids = read_fids_from_ecod_csv(ecod_csv)
    if fids and all(NUMERIC_FID_RE.match(fid) for fid in fids):
        print(f"ecod_domains.csv already contains canonical numeric f_id values ({len(fids):,} rows).")
        return fids

    raw_old = subprocess.check_output(
        ["git", "show", f"{git_rev}:backend/data/ecod_domains.csv"],
        cwd=REPO_ROOT,
    )
    old_text = raw_old.decode("utf-8")
    old_rows = list(csv.DictReader(io.StringIO(old_text)))
    with open(ecod_csv, "r", encoding="utf-8", newline="") as fh:
        cur_rows = list(csv.DictReader(fh))

    if len(old_rows) != len(cur_rows):
        raise RuntimeError("Row count mismatch against d605789; aborting restore.")
    for o, c in zip(old_rows, cur_rows):
        if (o["uniprot_id"], o["source_id"], o["domain_id"], o["range"]) != (
            c["uniprot_id"], c["source_id"], c["domain_id"], c["range"]
        ):
            raise RuntimeError("Row identity mismatch against d605789; aborting restore.")

    ecod_csv.write_text(old_text, encoding="utf-8", newline="")
    print(f"Restored canonical numeric f_id for {len(old_rows):,} rows in {ecod_csv}")
    return [r["f_id"].strip() for r in old_rows]


def main() -> None:
    parser = argparse.ArgumentParser(description="Build ECOD hierarchy lookup table")
    parser.add_argument(
        "--ecod-files",
        nargs="+",
        type=Path,
        required=True,
        help="One or more ECOD distribution domains.txt files (earlier files take precedence)",
    )
    parser.add_argument(
        "--no-restore-csv",
        action="store_true",
        help="Skip restoring numeric f_id in backend/data/ecod_domains.csv",
    )
    args = parser.parse_args()

    ecod_csv = DATA_DIR / "ecod_domains.csv"
    domains_csv = DATA_DIR / "domains.csv"
    out_json = DATA_DIR / "ecod_hierarchy.json"

    if not args.no_restore_csv:
        fids = restore_numeric_ecod_csv(ecod_csv)
    else:
        fids = read_fids_from_ecod_csv(ecod_csv)

    f_groups: Dict[str, List[str]] = {}
    t_groups: Dict[str, List[str]] = {}
    h_groups: Dict[str, List[str]] = {}
    x_groups: Dict[str, List[str]] = {}

    for p in args.ecod_files:
        n = parse_ecod_distribution_file(p, f_groups, t_groups, h_groups, x_groups)
        print(f"Parsed {p.name}: +{n:,} f_groups (total f={len(f_groups):,}, t={len(t_groups):,})")

    n_dom = merge_domains_csv(domains_csv, f_groups, t_groups, h_groups, x_groups)
    print(f"Merged domains.csv: +{n_dom:,} f_groups")

    exact_rows = t_rows = h_rows = x_rows = miss_rows = 0
    needed_f, needed_t, needed_h, needed_x = set(), set(), set(), set()

    for fid in fids:
        segs = fid.split(".")
        if fid in f_groups:
            exact_rows += 1
            needed_f.add(fid)
        elif len(segs) >= 3 and ".".join(segs[:3]) in t_groups:
            t_rows += 1
            needed_t.add(".".join(segs[:3]))
        elif len(segs) >= 2 and ".".join(segs[:2]) in h_groups:
            h_rows += 1
            needed_h.add(".".join(segs[:2]))
        elif len(segs) >= 1 and segs[0] in x_groups:
            x_rows += 1
            needed_x.add(segs[0])
        else:
            miss_rows += 1

    total = len(fids)
    print(f"\nCoverage across {total:,} ECOD domain rows:")
    print(f"  Exact F-group match: {exact_rows:,} ({100*exact_rows/total:.3f}%)")
    print(f"  T-group match:       {t_rows:,} ({100*t_rows/total:.3f}%)")
    print(f"  H-group fallback:    {h_rows:,} ({100*h_rows/total:.3f}%)")
    print(f"  X-group fallback:    {x_rows:,} ({100*x_rows/total:.3f}%)")
    print(f"  Unresolved:          {miss_rows:,} ({100*miss_rows/total:.4f}%)")

    payload = {
        "f_groups": {k: f_groups[k] for k in sorted(needed_f)},
        "t_groups": {k: t_groups[k] for k in sorted(needed_t)},
        "h_groups": {k: h_groups[k] for k in sorted(needed_h)},
        "x_groups": {k: x_groups[k] for k in sorted(needed_x)},
    }
    with open(out_json, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, separators=(",", ":"))

    # Spot-check a few well-known families
    for sample_id in ["2007.1.6.1", "2003.1.1.49", "2003.1.1.69", "1.1.1.3"]:
        print(f"  Sample {sample_id}: {payload['f_groups'].get(sample_id)}")

    size_mb = out_json.stat().st_size / (1024 * 1024)
    csv_mb = ecod_csv.stat().st_size / (1024 * 1024)
    print(
        f"\nWrote {out_json} ({size_mb:.2f} MB: "
        f"{len(payload['f_groups']):,} F, {len(payload['t_groups']):,} T, "
        f"{len(payload['h_groups']):,} H, {len(payload['x_groups']):,} X)"
    )
    print(f"ecod_domains.csv size: {csv_mb:.2f} MB")


if __name__ == "__main__":
    main()
