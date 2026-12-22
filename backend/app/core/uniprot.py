from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from dataclasses import dataclass, field
import json
import logging
from pathlib import Path
import random
import re
import sys
import threading
import time
from typing import Dict, Iterable, List, Optional, Set, Tuple

import pandas as pd
import requests

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants & organism canonicalization
# ---------------------------------------------------------------------------

EC_TOKEN_RE = re.compile(r"[,;\s]+")
NUMERIC_ECOD_FID_RE = re.compile(r"^(?:0\.)?(\d+\.\d+\.\d+\.(?:\d+|-))$")
IMPORTANT_FEATURE_TYPES = frozenset({"Active site", "Binding site"})

# Canonical NCBI TaxID -> KEGG organism code (keeps strain aliases consistent)
TAXID_TO_KEGG: Dict[str, str] = {
    "83333": "eco",
    "9606": "hsa",
    "243232": "mja",
    "559292": "sce",
    "4932": "sce",
    "3702": "ath",
    "284812": "spo",
    "10090": "mmu",
    "10116": "rno",
    "7227": "dme",
    "6239": "cel",
    "44689": "ddi",
    "7955": "dre",
    "39947": "osa",
    "224308": "bsu",
    "83332": "mtu",
    "208964": "pae",
    "99287": "stm",
    "1111708": "syn",
    "1148": "syn",
    "71421": "hin",
    "93061": "sau",
    "85962": "hpy",
    "192222": "cje",
    "237561": "cal",
    "171101": "spr",
    "242231": "ngo",
    "300267": "sdy",
    "272631": "mle",
    "4577": "zma",
    "3847": "gmx",
    "3055": "cre",
    "36329": "pfa",
    "188937": "mac",
    "192952": "mma",
    "273057": "sso",
    "186497": "pfu",
    "64091": "hal",
    "224325": "afu",
    "187420": "mth",
    "272562": "cac",
    "243277": "vch",
    "264203": "zmo",
}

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
]

_DEFAULT_TIMEOUT = (5, 12)
_MAX_RETRIES = 2
_RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
_DEFAULT_MAX_PER_EC = 12


# ---------------------------------------------------------------------------
# Dataclasses (backwards-compatible with enriched metadata)
# ---------------------------------------------------------------------------

@dataclass
class FeatureLocation:
    start: int
    end: int


@dataclass
class Feature:
    type: str
    location: FeatureLocation
    description: str
    domain_id: Optional[str] = None
    f_id: Optional[str] = None


@dataclass
class DomainRange:
    start: int
    end: int


@dataclass
class DomainHierarchy:
    A: str = "N/A"
    X: str = "N/A"
    H: str = "N/A"
    T: str = "N/A"
    F: str = "N/A"


@dataclass
class EcodDomain:
    domain_id: str
    f_id: str
    ranges: List[DomainRange]
    family_id: str = ""
    hierarchy: Optional[DomainHierarchy] = None


@dataclass
class UniProtEntry:
    primary_accession: str
    uniprot_kb_id: str
    features: List[Feature]
    organism_code: str = ""
    domains: List[EcodDomain] = field(default_factory=list)
    sequence_length: Optional[int] = None
    organism_name: str = ""
    protein_name: str = ""
    gene_name: str = ""
    reviewed: bool = False


# ---------------------------------------------------------------------------
# Thread-safe bounded TTL/LRU cache & HTTP session helpers
# ---------------------------------------------------------------------------

_NOT_FOUND = object()


class _TTLCache:
    """Thread-safe bounded LRU cache with separate positive/negative TTLs."""

    def __init__(self, maxsize: int = 2048, positive_ttl: float = 21600.0, negative_ttl: float = 300.0):
        self.maxsize = maxsize
        self.positive_ttl = positive_ttl
        self.negative_ttl = negative_ttl
        self._lock = threading.Lock()
        self._store: OrderedDict[str, Tuple[float, object]] = OrderedDict()

    def get(self, key: str):
        now = time.monotonic()
        with self._lock:
            item = self._store.get(key)
            if item is None:
                return None, False
            expires_at, value = item
            if now >= expires_at:
                del self._store[key]
                return None, False
            self._store.move_to_end(key)
            return (None if value is _NOT_FOUND else value), True

    def set(self, key: str, value: object, *, is_negative: bool = False) -> None:
        ttl = self.negative_ttl if is_negative else self.positive_ttl
        stored = _NOT_FOUND if is_negative else value
        expires_at = time.monotonic() + ttl
        with self._lock:
            self._store[key] = (expires_at, stored)
            self._store.move_to_end(key)
            while len(self._store) > self.maxsize:
                self._store.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()


_UNIPROT_ENTRY_CACHE = _TTLCache(maxsize=2048, positive_ttl=6 * 3600.0, negative_ttl=300.0)
_EC_FALLBACK_CACHE = _TTLCache(maxsize=512, positive_ttl=3600.0, negative_ttl=300.0)

_thread_local = threading.local()


def _get_session() -> requests.Session:
    sess = getattr(_thread_local, "session", None)
    if sess is None:
        sess = requests.Session()
        sess.headers.update({"Accept": "application/json", "User-Agent": "NEBULA/1.0"})
        _thread_local.session = sess
    return sess


def clear_uniprot_caches() -> None:
    """Clear in-memory UniProt entry and EC fallback caches (useful in tests)."""
    _UNIPROT_ENTRY_CACHE.clear()
    _EC_FALLBACK_CACHE.clear()


def _http_get_json(
    url: str,
    params: Optional[Dict] = None,
    timeout: Tuple[float, float] = _DEFAULT_TIMEOUT,
    max_retries: int = _MAX_RETRIES,
) -> Tuple[Optional[Dict], int, Dict[str, str]]:
    """Perform a GET request with timeout and bounded retries on transient errors."""
    sess = _get_session()
    last_exc: Optional[Exception] = None
    for attempt in range(max_retries + 1):
        try:
            resp = sess.get(url, params=params, timeout=timeout)
            if resp.status_code == 404:
                return None, 404, dict(resp.headers)
            if resp.status_code in _RETRY_STATUSES and attempt < max_retries:
                backoff = (0.5 * (2 ** attempt)) + random.uniform(0, 0.25)
                time.sleep(backoff)
                continue
            resp.raise_for_status()
            return resp.json(), resp.status_code, dict(resp.headers)
        except (requests.RequestException, ValueError) as exc:
            last_exc = exc
            if attempt < max_retries:
                backoff = (0.5 * (2 ** attempt)) + random.uniform(0, 0.25)
                time.sleep(backoff)
                continue
            logger.warning("UniProt request failed for %s: %s", url, exc)
            return None, 0, {}
    logger.warning("UniProt request exhausted retries for %s: %s", url, last_exc)
    return None, 0, {}


# ---------------------------------------------------------------------------
# Parsing helpers (resilient to missing/fuzzy UniProt fields)
# ---------------------------------------------------------------------------

def parse_range(range_str: str) -> List[DomainRange]:
    """Parse ECOD range string (e.g. '6-70,131-230') into list of DomainRange objects."""
    ranges: List[DomainRange] = []
    if not range_str or pd.isna(range_str):
        return ranges
    for pair in str(range_str).split(","):
        pair = pair.strip()
        if "-" not in pair:
            continue
        # Strip optional chain prefix like "A:10-200"
        if ":" in pair:
            pair = pair.split(":", 1)[1]
        parts = pair.split("-", 1)
        try:
            start, end = int(parts[0].strip()), int(parts[1].strip())
        except (ValueError, IndexError):
            continue
        if start <= end:
            ranges.append(DomainRange(start, end))
    return ranges


def is_feature_in_range(feature: Feature, domain_range: DomainRange) -> bool:
    """Check if feature falls within a domain range."""
    return (
        feature.location.start >= domain_range.start
        and feature.location.end <= domain_range.end
    )


def parse_location(location_data: Optional[Dict]) -> Optional[FeatureLocation]:
    """Parse location data from a UniProt feature; returns None for fuzzy/unknown endpoints."""
    if not isinstance(location_data, dict):
        return None
    start_obj = location_data.get("start")
    end_obj = location_data.get("end")
    if not isinstance(start_obj, dict) or not isinstance(end_obj, dict):
        return None
    start_val = start_obj.get("value")
    end_val = end_obj.get("value")
    if start_val is None or end_val is None:
        return None
    try:
        return FeatureLocation(start=int(start_val), end=int(end_val))
    except (TypeError, ValueError):
        return None


def parse_feature(feature_data: Dict) -> Optional[Feature]:
    """Parse a single feature from a UniProt API response, including ligand metadata."""
    if not isinstance(feature_data, dict):
        return None
    loc = parse_location(feature_data.get("location"))
    if loc is None:
        return None

    ftype = str(feature_data.get("type") or "").strip()
    desc = str(feature_data.get("description") or "").strip()

    # UniProt REST JSON v2 places binding-site ligand info under 'ligand' / 'ligandPart'
    ligand = feature_data.get("ligand")
    if isinstance(ligand, dict):
        lig_name = str(ligand.get("name") or "").strip()
        lig_part = feature_data.get("ligandPart")
        part_name = str(lig_part.get("name") or "").strip() if isinstance(lig_part, dict) else ""
        if lig_name:
            lig_label = f"{lig_name} ({part_name})" if part_name else lig_name
            if not desc:
                desc = lig_label
            elif lig_name.lower() not in desc.lower():
                desc = f"{lig_label}; {desc}"

    return Feature(type=ftype, location=loc, description=desc)


def extract_organism_code(entry_data: Dict) -> str:
    """Derive a concise organism code (KEGG code preferred, else UniProt species mnemonic)."""
    org = entry_data.get("organism") or {}
    taxid = str(org.get("taxonId", "")).strip()
    if taxid in TAXID_TO_KEGG:
        return TAXID_TO_KEGG[taxid]

    kegg_codes: List[str] = []
    for xref in entry_data.get("uniProtKBCrossReferences") or []:
        if xref.get("database") == "KEGG":
            xref_id = str(xref.get("id") or "")
            if ":" in xref_id:
                code = xref_id.split(":", 1)[0].strip().lower()
                # Real KEGG organism codes are 3-5 letters (exclude 'ag:'/'vg:' database prefixes)
                if re.match(r"^[a-z]{3,5}$", code):
                    kegg_codes.append(code)
    if kegg_codes:
        kegg_codes.sort(key=lambda c: (len(c), c))
        return kegg_codes[0]

    kb_id = str(entry_data.get("uniProtkbId") or "")
    if "_" in kb_id:
        suffix = kb_id.rsplit("_", 1)[-1].strip().lower()
        if re.match(r"^[a-z0-9]{2,8}$", suffix):
            return suffix
    return ""


def parse_uniprot_entry(entry_data: Dict, organism_code: str = "") -> UniProtEntry:
    """Parse a single UniProt entry from API JSON without crashing on optional/fuzzy fields."""
    if not isinstance(entry_data, dict) or not entry_data.get("primaryAccession"):
        raise KeyError("Missing primaryAccession in UniProt entry")

    primary_acc = str(entry_data["primaryAccession"]).strip()
    kb_id = str(entry_data.get("uniProtkbId") or primary_acc).strip()

    org = entry_data.get("organism") or {}
    common_name = str(org.get("commonName") or "").strip()
    sci_name = str(org.get("scientificName") or "").strip()
    organism_name = common_name or sci_name or "Unknown organism"

    resolved_org_code = (organism_code or "").strip() or extract_organism_code(entry_data)

    # Protein display name
    protein_name = ""
    pdesc = entry_data.get("proteinDescription") or {}
    rec = pdesc.get("recommendedName") or {}
    if isinstance(rec, dict):
        protein_name = str((rec.get("fullName") or {}).get("value") or "").strip()
    if not protein_name:
        subs = pdesc.get("submissionNames") or []
        if isinstance(subs, list) and subs:
            protein_name = str((subs[0].get("fullName") or {}).get("value") or "").strip()

    # Primary gene symbol
    gene_name = ""
    genes = entry_data.get("genes") or []
    if isinstance(genes, list) and genes:
        g0 = genes[0] or {}
        gene_name = str((g0.get("geneName") or {}).get("value") or "").strip()
        if not gene_name:
            olns = g0.get("orderedLocusNames") or []
            if isinstance(olns, list) and olns:
                gene_name = str(olns[0].get("value") or "").strip()

    seq_len_raw = (entry_data.get("sequence") or {}).get("length")
    try:
        seq_len = int(seq_len_raw) if seq_len_raw is not None else None
    except (TypeError, ValueError):
        seq_len = None

    entry_type = str(entry_data.get("entryType") or "").lower()
    reviewed = "reviewed" in entry_type and "unreviewed" not in entry_type

    features: List[Feature] = []
    for raw_feat in entry_data.get("features") or []:
        parsed = parse_feature(raw_feat)
        if parsed is not None:
            features.append(parsed)

    return UniProtEntry(
        primary_accession=primary_acc,
        uniprot_kb_id=f"{organism_name} ({kb_id})",
        features=features,
        organism_code=resolved_org_code,
        domains=[],
        sequence_length=seq_len,
        organism_name=organism_name,
        protein_name=protein_name,
        gene_name=gene_name,
        reviewed=reviewed,
    )


# ---------------------------------------------------------------------------
# O(1) Startup Indexes for ECOD domains, ECOD hierarchy, and EC -> proteins
# ---------------------------------------------------------------------------

class EcodIndex:
    """In-memory O(1) index of ECOD domain assignments and A/X/H/T/F hierarchy names."""

    def __init__(
        self,
        ecod_df: Optional[pd.DataFrame] = None,
        domain_df: Optional[pd.DataFrame] = None,
        hierarchy_path: Optional[Path] = None,
        hierarchy_data: Optional[Dict] = None,
        ecod_csv_path: Optional[Path] = None,
    ):
        self.by_accession: Dict[str, List[Tuple[str, str, str]]] = {}
        self.f_groups: Dict[str, List[str]] = {}
        self.t_groups: Dict[str, List[str]] = {}
        self.h_groups: Dict[str, List[str]] = {}
        self.x_groups: Dict[str, List[str]] = {}
        self.domain_fid_by_acc_dom: Dict[Tuple[str, str], str] = {}
        self.domain_fid_by_desc: Dict[str, str] = {}

        # Load hierarchy table from JSON or dict
        if hierarchy_data is None and hierarchy_path is not None and Path(hierarchy_path).exists():
            with open(hierarchy_path, "r", encoding="utf-8") as fh:
                hierarchy_data = json.load(fh)
        if isinstance(hierarchy_data, dict):
            self.f_groups = dict(hierarchy_data.get("f_groups") or {})
            self.t_groups = dict(hierarchy_data.get("t_groups") or {})
            self.h_groups = dict(hierarchy_data.get("h_groups") or {})
            self.x_groups = dict(hierarchy_data.get("x_groups") or {})

        # Index domains.csv as supplementary hierarchy & family_id lookup
        if domain_df is not None and not domain_df.empty:
            cols = set(domain_df.columns)
            for row in domain_df.itertuples(index=False):
                acc = str(getattr(row, "accession", "") or "").strip() if "accession" in cols else ""
                did = str(getattr(row, "domain_id", "") or "").strip() if "domain_id" in cols else ""
                fid = str(getattr(row, "f_id", "") or "").strip() if "f_id" in cols else ""
                tid = str(getattr(row, "t_id", "") or "").strip() if "t_id" in cols else ""
                if acc and did and fid and fid != "nan":
                    self.domain_fid_by_acc_dom[(acc, did)] = fid
                if {"A", "X", "H", "T", "F"}.issubset(cols):
                    a_n = str(getattr(row, "A", "") or "N/A").strip()
                    x_n = str(getattr(row, "X", "") or "N/A").strip()
                    h_n = str(getattr(row, "H", "") or "N/A").strip()
                    t_n = str(getattr(row, "T", "") or "N/A").strip()
                    f_n = str(getattr(row, "F", "") or "N/A").strip()
                    if fid and fid != "nan":
                        self.f_groups.setdefault(fid, [a_n, x_n, h_n, t_n, f_n])
                        self.domain_fid_by_desc.setdefault(f"{a_n}.{x_n}.{h_n}.{t_n}.{f_n}", fid)
                    if tid and tid != "nan":
                        self.t_groups.setdefault(tid, [a_n, x_n, h_n, t_n])

        # Index ecod_domains.csv by uniprot_id (stream CSV directly when path given to avoid a ~300 MB DataFrame)
        intern = sys.intern
        by_acc = self.by_accession
        if ecod_csv_path is not None and Path(ecod_csv_path).exists():
            with open(ecod_csv_path, "r", encoding="utf-8", newline="") as fh:
                reader = csv.reader(fh)
                header = next(reader, None)
                if header:
                    col = {name.strip(): i for i, name in enumerate(header)}
                    i_uid = col.get("uniprot_id", 0)
                    i_did = col.get("domain_id", 2)
                    i_fid = col.get("f_id", 3)
                    i_rng = col.get("range", 4)
                    need = max(i_uid, i_did, i_fid, i_rng) + 1
                    for row in reader:
                        if len(row) < need:
                            continue
                        uid = row[i_uid].strip()
                        if not uid:
                            continue
                        item = (intern(row[i_did].strip()), intern(row[i_fid].strip()), row[i_rng].strip())
                        bucket = by_acc.get(uid)
                        if bucket is None:
                            by_acc[uid] = [item]
                        else:
                            bucket.append(item)
        elif ecod_df is not None and not ecod_df.empty:
            uids = ecod_df["uniprot_id"].fillna("").astype(str).tolist()
            dids = ecod_df["domain_id"].fillna("").astype(str).tolist()
            fids = ecod_df["f_id"].fillna("").astype(str).tolist()
            rngs = ecod_df["range"].fillna("").astype(str).tolist()
            for uid, did, fid, rng in zip(uids, dids, fids, rngs):
                uid = uid.strip()
                if not uid:
                    continue
                bucket = by_acc.get(uid)
                item = (intern(did.strip()), intern(fid.strip()), rng.strip())
                if bucket is None:
                    by_acc[uid] = [item]
                else:
                    bucket.append(item)

        self.accessions: Set[str] = set(self.by_accession.keys())

    def resolve_hierarchy(
        self,
        raw_f_id: str,
        accession: str = "",
        domain_id: str = "",
    ) -> Tuple[str, str, DomainHierarchy]:
        """Resolve a raw f_id (numeric '2003.1.1.49', legacy '0.2003.1.1.49',
        T-group '375.1.1.-', or descriptive 'A.X.H.T.F') into:
            (descriptive_f_id, numeric_family_id, DomainHierarchy)
        """
        raw = str(raw_f_id or "").strip()
        m = NUMERIC_ECOD_FID_RE.match(raw)

        if m:
            numeric_fid = m.group(1)
            segs = numeric_fid.split(".")
            if numeric_fid in self.f_groups:
                a_n, x_n, h_n, t_n, f_n = self.f_groups[numeric_fid]
                hier = DomainHierarchy(A=a_n, X=x_n, H=h_n, T=t_n, F=f_n)
                return f"{a_n}.{x_n}.{h_n}.{t_n}.{f_n}", numeric_fid, hier
            t_id = ".".join(segs[:3])
            if t_id in self.t_groups:
                a_n, x_n, h_n, t_n = self.t_groups[t_id]
                f_n = "Unassigned" if segs[3] == "-" else f"Family {numeric_fid}"
                hier = DomainHierarchy(A=a_n, X=x_n, H=h_n, T=t_n, F=f_n)
                return f"{a_n}.{x_n}.{h_n}.{t_n}.{f_n}", numeric_fid, hier
            h_id = ".".join(segs[:2])
            if h_id in self.h_groups:
                a_n, x_n, h_n = self.h_groups[h_id]
                hier = DomainHierarchy(A=a_n, X=x_n, H=h_n, T="N/A", F="N/A")
                return f"{a_n}.{x_n}.{h_n}.N/A.N/A", numeric_fid, hier
            x_id = segs[0]
            if x_id in self.x_groups:
                a_n, x_n = self.x_groups[x_id]
                hier = DomainHierarchy(A=a_n, X=x_n, H="N/A", T="N/A", F="N/A")
                return f"{a_n}.{x_n}.N/A.N/A.N/A", numeric_fid, hier
            # Fallback if completely absent from hierarchy tables
            hier = DomainHierarchy(A="N/A", X=segs[0], H=segs[1], T=segs[2], F=segs[3])
            return raw, numeric_fid, hier

        # Legacy descriptive string ("A.X.H.T.F")
        numeric_fid = self.domain_fid_by_acc_dom.get((accession, domain_id), "")
        if not numeric_fid:
            numeric_fid = self.domain_fid_by_desc.get(raw, "")
        if numeric_fid and numeric_fid in self.f_groups:
            a_n, x_n, h_n, t_n, f_n = self.f_groups[numeric_fid]
            hier = DomainHierarchy(A=a_n, X=x_n, H=h_n, T=t_n, F=f_n)
            return f"{a_n}.{x_n}.{h_n}.{t_n}.{f_n}", numeric_fid, hier

        parts = raw.split(".") if raw else []
        hier = DomainHierarchy(
            A=parts[0] if len(parts) > 0 and parts[0] else "N/A",
            X=parts[1] if len(parts) > 1 and parts[1] else "N/A",
            H=parts[2] if len(parts) > 2 and parts[2] else "N/A",
            T=parts[3] if len(parts) > 3 and parts[3] else "N/A",
            F=".".join(parts[4:]) if len(parts) > 4 and parts[4] else "N/A",
        )
        return raw, numeric_fid, hier

    def get_domains_for_accession(self, accession: str) -> List[EcodDomain]:
        rows = self.by_accession.get(accession)
        if not rows:
            return []
        domains: List[EcodDomain] = []
        for domain_id, raw_f_id, range_str in rows:
            ranges = parse_range(range_str)
            if not ranges:
                continue
            desc_fid, numeric_fid, hier = self.resolve_hierarchy(raw_f_id, accession, domain_id)
            domains.append(
                EcodDomain(
                    domain_id=domain_id,
                    f_id=desc_fid,
                    ranges=ranges,
                    family_id=numeric_fid,
                    hierarchy=hier,
                )
            )
        domains.sort(key=lambda d: (min(r.start for r in d.ranges), d.domain_id))
        return domains


def _infer_org_code_from_name(organism_name: str) -> str:
    org = str(organism_name or "")
    for hint, code in DOMAIN_ORG_HINTS:
        if hint in org:
            return code
    return ""


class EcProteinIndex:
    """In-memory O(1) index for EC -> accessions and exact EC -> domains.csv rows."""

    def __init__(
        self,
        gene_mapper: Dict[str, List[str]],
        domain_df: Optional[pd.DataFrame] = None,
        ecod_accessions: Optional[Set[str]] = None,
        max_per_ec: int = _DEFAULT_MAX_PER_EC,
    ):
        self.ecod_accessions: Set[str] = ecod_accessions or set()
        self.accessions_by_ec: Dict[str, List[Dict]] = {}
        self.domain_rows_by_ec: Dict[str, List[Dict]] = {}

        # 1. Index gene_mapper.json (preserves key/accession priority order, deduplicates)
        seen_by_ec: Dict[str, Set[str]] = {}
        for key, accessions in (gene_mapper or {}).items():
            if ":" not in key:
                continue
            ec, org_code = key.split(":", 1)
            ec = ec.strip()
            org_code = org_code.strip()
            if not ec:
                continue
            seen = seen_by_ec.setdefault(ec, set())
            bucket = self.accessions_by_ec.setdefault(ec, [])
            for acc in accessions or []:
                acc_clean = str(acc).strip()
                if not acc_clean or acc_clean in seen:
                    continue
                seen.add(acc_clean)
                bucket.append(
                    {
                        "accession": acc_clean,
                        "organism_code": org_code,
                        "has_ecod": acc_clean in self.ecod_accessions,
                    }
                )

        # 2. Index domains.csv by exact EC tokens (for /api/ec/{ec} AND as local accession supplement)
        if domain_df is not None and not domain_df.empty and "ec" in domain_df.columns:
            cols = set(domain_df.columns)
            raw_domain_buckets: Dict[str, List[Tuple[Tuple, Dict]]] = {}
            for row in domain_df.itertuples(index=False):
                ec_raw = getattr(row, "ec", None)
                if pd.isna(ec_raw) or not str(ec_raw).strip():
                    continue
                tokens = [t.strip() for t in EC_TOKEN_RE.split(str(ec_raw)) if t.strip()]
                if not tokens:
                    continue

                acc = str(getattr(row, "accession", "") or "").strip() if "accession" in cols else ""
                org_name = str(getattr(row, "organism_name", "") or "").strip() if "organism_name" in cols else ""
                dom_id = str(getattr(row, "domain_id", "") or "").strip() if "domain_id" in cols else ""

                record = {
                    "accession": acc,
                    "organism_name": org_name,
                    "domain_id": dom_id,
                    "A": _clean_val(getattr(row, "A", "")) if "A" in cols else "",
                    "X": _clean_val(getattr(row, "X", "")) if "X" in cols else "",
                    "H": _clean_val(getattr(row, "H", "")) if "H" in cols else "",
                    "T": _clean_val(getattr(row, "T", "")) if "T" in cols else "",
                    "F": _clean_val(getattr(row, "F", "")) if "F" in cols else "",
                    "range": _clean_val(getattr(row, "range", "")) if "range" in cols else "",
                    "length": int(getattr(row, "length")) if "length" in cols and pd.notna(getattr(row, "length")) else None,
                    "family_id": _clean_val(getattr(row, "f_id", "")) if "f_id" in cols else "",
                }
                sort_k = (org_name, acc, dom_id)

                for tok in set(tokens):
                    raw_domain_buckets.setdefault(tok, []).append((sort_k, record))
                    # Supplement accessions_by_ec if this EC wasn't covered in gene_mapper
                    if acc and tok not in seen_by_ec:
                        seen = seen_by_ec.setdefault(tok, set())
                        bucket = self.accessions_by_ec.setdefault(tok, [])
                        if acc not in seen:
                            seen.add(acc)
                            bucket.append(
                                {
                                    "accession": acc,
                                    "organism_code": _infer_org_code_from_name(org_name),
                                    "has_ecod": acc in self.ecod_accessions,
                                }
                            )

            for tok, items in raw_domain_buckets.items():
                # Deduplicate exact (accession, domain_id, range) rows and sort deterministically
                items.sort(key=lambda pair: pair[0])
                deduped: List[Dict] = []
                seen_rec = set()
                for _, rec in items:
                    sig = (rec["accession"], rec["domain_id"], rec["range"])
                    if sig not in seen_rec:
                        seen_rec.add(sig)
                        deduped.append(rec)
                self.domain_rows_by_ec[tok] = deduped

        # 3. Ensure ECOD-backed entries come first (stable sort preserves curated org priority) & cap
        for ec, bucket in self.accessions_by_ec.items():
            if self.ecod_accessions:
                bucket.sort(key=lambda item: 0 if item["has_ecod"] else 1)
            if max_per_ec and len(bucket) > max_per_ec:
                self.accessions_by_ec[ec] = bucket[:max_per_ec]

    def get_accessions(self, ec_id: str) -> List[Dict]:
        items = self.accessions_by_ec.get(ec_id.strip(), [])
        return [dict(item) for item in items]

    def get_domain_rows(self, ec_id: str) -> List[Dict]:
        return [dict(r) for r in self.domain_rows_by_ec.get(ec_id.strip(), [])]


def _clean_val(val) -> str:
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return ""
    s = str(val).strip()
    return "" if s.lower() == "nan" else s


# ---------------------------------------------------------------------------
# Live UniProt API fetching (cached, bounded, reviewed + ECOD-aware)
# ---------------------------------------------------------------------------

def _search_uniprot_query(
    query: str,
    max_entries: int = 25,
    max_pages: int = 2,
) -> List[Dict]:
    """Run a bounded UniProtKB search and return raw JSON entry dicts."""
    base_url = "https://rest.uniprot.org/uniprotkb/search"
    params: Dict[str, object] = {
        "query": query,
        "format": "json",
        "size": min(25, max(max_entries, 10)),
    }
    raw_entries: List[Dict] = []
    for _ in range(max_pages):
        data, status, headers = _http_get_json(base_url, params=params)
        if not data or status != 200:
            break
        batch = data.get("results") or []
        raw_entries.extend(batch)
        if len(raw_entries) >= max_entries:
            break

        link_header = headers.get("link") or headers.get("Link") or ""
        next_cursor = None
        for link in link_header.split(","):
            if 'rel="next"' in link and "cursor=" in link:
                next_cursor = link.split("cursor=", 1)[1].split("&", 1)[0].split(">", 1)[0]
                break
        if not next_cursor:
            break
        params["cursor"] = next_cursor
    return raw_entries


def _has_alphafold_xref(entry_data: Dict) -> bool:
    for xref in entry_data.get("uniProtKBCrossReferences") or []:
        if xref.get("database") == "AlphaFoldDB":
            return True
    return False


def get_uniprot_entries(
    ec_id: str,
    min_results: int = 10,
    ecod_accessions: Optional[Set[str]] = None,
) -> List[UniProtEntry]:
    """Fetch and parse UniProt entries for an EC number using a tiered, bounded search:
      1. Reviewed (Swiss-Prot) entries first (`ec:{ec_id} AND reviewed:true`).
      2. AlphaFoldDB-backed entries (`ec:{ec_id} AND database:alphafolddb`) if none reviewed.
      3. Broad `ec:{ec_id}` if still empty.

    Also populates `_UNIPROT_ENTRY_CACHE` with every returned entry so subsequent
    `/api/accession/{acc}/domains` and `/api/accession/{acc}/pdb` calls require zero extra HTTP requests.
    """
    ec_id = ec_id.strip()
    ecod_set = ecod_accessions or set()
    limit = max(1, min(int(min_results), 25))

    raw_entries = _search_uniprot_query(
        f"ec:{ec_id} AND reviewed:true",
        max_entries=max(limit * 2, 25),
        max_pages=2,
    )
    if not raw_entries:
        raw_entries = _search_uniprot_query(
            f"ec:{ec_id} AND database:alphafolddb",
            max_entries=max(limit * 2, 25),
            max_pages=1,
        )
    if not raw_entries:
        raw_entries = _search_uniprot_query(
            f"ec:{ec_id}",
            max_entries=limit,
            max_pages=1,
        )

    parsed_pairs: List[Tuple[Tuple, UniProtEntry]] = []
    seen_acc: Set[str] = set()
    for raw in raw_entries:
        acc = str(raw.get("primaryAccession") or "").strip()
        if not acc or acc in seen_acc:
            continue
        seen_acc.add(acc)
        # Warm accession cache so downstream /domains and /pdb calls are instant
        _UNIPROT_ENTRY_CACHE.set(acc, raw)
        try:
            entry = parse_uniprot_entry(raw)
        except KeyError:
            continue
        in_ecod = acc in ecod_set
        has_afdb = _has_alphafold_xref(raw) or in_ecod
        rank = (
            0 if (entry.reviewed and in_ecod) else
            1 if (entry.reviewed and has_afdb) else
            2 if in_ecod else
            3 if entry.reviewed else
            4 if has_afdb else 5,
            0 if len(acc) == 6 else 1,
            acc,
        )
        parsed_pairs.append((rank, entry))

    parsed_pairs.sort(key=lambda pair: pair[0])

    # Prefer distinct organisms first, then fill up to limit
    chosen: List[UniProtEntry] = []
    seen_orgs: Set[str] = set()
    leftovers: List[UniProtEntry] = []
    for _, entry in parsed_pairs:
        org_key = entry.organism_code or entry.organism_name
        if org_key and org_key not in seen_orgs:
            seen_orgs.add(org_key)
            chosen.append(entry)
            if len(chosen) >= limit:
                break
        else:
            leftovers.append(entry)
    for entry in leftovers:
        if len(chosen) >= limit:
            break
        chosen.append(entry)
    return chosen


def fetch_uniprot_by_accession(accession: str) -> Optional[Dict]:
    """Fetch a single UniProt entry JSON by accession ID (with bounded TTL cache & retries)."""
    acc = str(accession or "").strip().upper()
    if not acc:
        return None

    cached, hit = _UNIPROT_ENTRY_CACHE.get(acc)
    if hit:
        return cached  # may be None for cached 404

    url = f"https://rest.uniprot.org/uniprotkb/{acc}"
    data, status, _ = _http_get_json(url)
    if status == 404:
        _UNIPROT_ENTRY_CACHE.set(acc, None, is_negative=True)
        return None
    if data is not None and status == 200:
        _UNIPROT_ENTRY_CACHE.set(acc, data)
        # Also alias under canonical primaryAccession if accession was secondary/merged
        primary = str(data.get("primaryAccession") or "").strip().upper()
        if primary and primary != acc:
            _UNIPROT_ENTRY_CACHE.set(primary, data)
        return data
    # Transient failure (status 0 / 5xx): do NOT cache as missing
    return None


def list_accessions_for_ec(
    ec_id: str,
    gene_mapper: Dict,
    ec_index: Optional[EcProteinIndex] = None,
    ecod_accessions: Optional[Set[str]] = None,
    max_results: int = _DEFAULT_MAX_PER_EC,
) -> List[Dict]:
    """List candidate UniProt accessions for an EC number.

    1. Instant O(1) lookup from precomputed `ec_index` (or `gene_mapper` dict if
       called standalone without `ec_index`).
    2. If not present locally, runs a cached, reviewed-first, ECOD-aware UniProtKB
       fallback search (which also warms `_UNIPROT_ENTRY_CACHE`).
    """
    ec_id = ec_id.strip()
    ecod_set = ecod_accessions if ecod_accessions is not None else (
        ec_index.ecod_accessions if ec_index is not None else set()
    )

    if ec_index is not None:
        local = ec_index.get_accessions(ec_id)
        if local:
            return local[:max_results]
    else:
        prefix = f"{ec_id}:"
        seen: Set[str] = set()
        result: List[Dict] = []
        for key, accessions in (gene_mapper or {}).items():
            if not key.startswith(prefix):
                continue
            organism_code = key[len(prefix):]
            for accession in accessions:
                if accession in seen:
                    continue
                seen.add(accession)
                result.append(
                    {
                        "accession": accession,
                        "organism_code": organism_code,
                        "has_ecod": accession in ecod_set,
                    }
                )
        if result:
            if ecod_set:
                result.sort(key=lambda item: 0 if item["has_ecod"] else 1)
            return result[:max_results]

    # Fallback cache check
    cached_fb, hit = _EC_FALLBACK_CACHE.get(ec_id)
    if hit:
        return [dict(item) for item in (cached_fb or [])]

    entries = get_uniprot_entries(ec_id, min_results=max_results, ecod_accessions=ecod_set)
    fallback_list = [
        {
            "accession": entry.primary_accession,
            "organism_code": entry.organism_code,
            "has_ecod": entry.primary_accession in ecod_set,
            "reviewed": entry.reviewed,
        }
        for entry in entries
    ]
    _EC_FALLBACK_CACHE.set(ec_id, fallback_list, is_negative=(len(fallback_list) == 0))
    return [dict(item) for item in fallback_list]


def get_single_uniprot_entry(accession: str, organism_code: str = "") -> Optional[UniProtEntry]:
    """Fetch and parse a single UniProt entry by accession."""
    entry_data = fetch_uniprot_by_accession(accession)
    if entry_data is None:
        return None
    try:
        return parse_uniprot_entry(entry_data, organism_code=organism_code)
    except KeyError:
        return None


def get_uniprot_entries_from_mapper(
    ec_id: str,
    gene_mapper: Dict,
    ec_index: Optional[EcProteinIndex] = None,
    ecod_accessions: Optional[Set[str]] = None,
    max_results: int = _DEFAULT_MAX_PER_EC,
) -> List[UniProtEntry]:
    """Resolve candidate accessions for an EC and fetch their UniProt entries concurrently."""
    accessions = list_accessions_for_ec(
        ec_id,
        gene_mapper,
        ec_index=ec_index,
        ecod_accessions=ecod_accessions,
        max_results=max_results,
    )
    if not accessions:
        return []

    def _fetch_one(idx_item: Tuple[int, Dict]) -> Tuple[int, Optional[UniProtEntry]]:
        idx, item = idx_item
        entry = get_single_uniprot_entry(
            item["accession"],
            organism_code=item.get("organism_code", ""),
        )
        return idx, entry

    results_by_idx: Dict[int, UniProtEntry] = {}
    worker_count = min(6, len(accessions))
    if worker_count <= 1:
        _, entry = _fetch_one((0, accessions[0]))
        if entry is not None:
            results_by_idx[0] = entry
    else:
        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            futures = [pool.submit(_fetch_one, (i, item)) for i, item in enumerate(accessions)]
            for fut in as_completed(futures):
                idx, entry = fut.result()
                if entry is not None:
                    results_by_idx[idx] = entry

    return [results_by_idx[i] for i in sorted(results_by_idx)]


def filter_important_features(entry: UniProtEntry) -> UniProtEntry:
    """Filter only Active site and Binding site features."""
    entry.features = [f for f in entry.features if f.type in IMPORTANT_FEATURE_TYPES]
    return entry


def integrate_ecod_data(
    entries: List[UniProtEntry],
    ecod_df: Optional[pd.DataFrame] = None,
    domain_df: Optional[pd.DataFrame] = None,
    ecod_index: Optional[EcodIndex] = None,
) -> List[UniProtEntry]:
    """Integrate ECOD domain information with UniProt entries.

    Uses O(1) `ecod_index` when supplied (default in MetabolicViewer), or builds
    an ad-hoc lookup over `ecod_df`/`domain_df` for backwards compatibility.
    """
    if ecod_index is None:
        ecod_index = EcodIndex(ecod_df=ecod_df, domain_df=domain_df)

    modified_entries: List[UniProtEntry] = []
    for entry in entries:
        domains = ecod_index.get_domains_for_accession(entry.primary_accession)
        entry.domains = domains

        for feature in entry.features:
            feature.domain_id = None
            feature.f_id = None
            for domain in domains:
                for domain_range in domain.ranges:
                    if is_feature_in_range(feature, domain_range):
                        feature.domain_id = domain.domain_id
                        feature.f_id = domain.f_id
                        break
                if feature.domain_id:
                    break

        modified_entries.append(entry)

    return modified_entries


def print_integrated_results(entries: List[UniProtEntry]) -> None:
    """Print results in a readable format."""
    for entry in entries:
        print(f"\nEntry: {entry.primary_accession} ({entry.uniprot_kb_id})")
        if entry.domains:
            print("Domains:")
            for domain in entry.domains:
                print(f"  - {domain.domain_id} (Family: {domain.f_id} [{domain.family_id}])")
                print("    Ranges:", ", ".join(f"{r.start}-{r.end}" for r in domain.ranges))

        print("Features:")
        for feature in entry.features:
            domain_info = (
                f" [Domain: {feature.domain_id}, Family: {feature.f_id}]"
                if feature.domain_id
                else " [No matching domain]"
            )
            print(
                f"  - {feature.type} at positions {feature.location.start}-{feature.location.end}: "
                f"{feature.description}{domain_info}"
            )
