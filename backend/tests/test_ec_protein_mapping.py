"""Unit and integration tests for EC -> protein -> ECOD domain mapping."""
from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import asyncio
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import pandas as pd

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.uniprot import (  # noqa: E402
    DomainHierarchy,
    EcProteinIndex,
    EcodIndex,
    clear_uniprot_caches,
    extract_organism_code,
    fetch_uniprot_by_accession,
    filter_important_features,
    get_single_uniprot_entry,
    integrate_ecod_data,
    list_accessions_for_ec,
    parse_feature,
    parse_location,
    parse_range,
    parse_uniprot_entry,
)
from app.core.viewer import MetabolicViewer, get_uniprot_from_ec  # noqa: E402


class TestUniProtParsing(unittest.TestCase):
    def test_parse_location_handles_unknown_modifier_without_crashing(self):
        self.assertIsNone(parse_location({"start": {"modifier": "UNKNOWN"}, "end": {"value": 50}}))
        self.assertIsNone(parse_location({"start": {"value": 10}, "end": {"modifier": "UNKNOWN"}}))
        self.assertIsNone(parse_location(None))
        loc = parse_location({"start": {"value": 42}, "end": {"value": 42}})
        self.assertEqual((loc.start, loc.end), (42, 42))

    def test_parse_feature_extracts_ligand_name_for_binding_site(self):
        raw = {
            "type": "Binding site",
            "location": {"start": {"value": 152}, "end": {"value": 152}},
            "description": "",
            "ligand": {"name": "NAD(+)", "id": "ChEBI:CHEBI:57540"},
            "ligandPart": {"name": "nicotinamide"},
        }
        feat = parse_feature(raw)
        self.assertIsNotNone(feat)
        self.assertEqual(feat.type, "Binding site")
        self.assertEqual(feat.description, "NAD(+) (nicotinamide)")

    def test_parse_uniprot_entry_survives_missing_features_and_fuzzy_feature(self):
        # Missing 'features' key altogether should not raise KeyError
        minimal = {
            "primaryAccession": "P12345",
            "uniProtkbId": "TEST_ECOLI",
            "entryType": "UniProtKB reviewed (Swiss-Prot)",
            "organism": {"scientificName": "Escherichia coli (strain K12)", "taxonId": 83333},
            "sequence": {"length": 312},
            "proteinDescription": {"recommendedName": {"fullName": {"value": "Test enzyme"}}},
            "genes": [{"geneName": {"value": "tstA"}}],
            "uniProtKBCrossReferences": [
                {"database": "KEGG", "id": "ag:CAA12345"},
                {"database": "KEGG", "id": "ecj:JW0001"},
                {"database": "KEGG", "id": "eco:b0001"},
            ],
        }
        entry = parse_uniprot_entry(minimal)
        self.assertEqual(entry.primary_accession, "P12345")
        self.assertEqual(entry.features, [])
        self.assertEqual(entry.sequence_length, 312)
        self.assertEqual(entry.organism_code, "eco")  # canonicalized from taxid 83333, ignoring ag/ecj
        self.assertEqual(entry.protein_name, "Test enzyme")
        self.assertEqual(entry.gene_name, "tstA")
        self.assertTrue(entry.reviewed)

        # Entry containing an UNKNOWN-location Chain feature alongside a valid Active site
        with_fuzzy = dict(minimal)
        with_fuzzy["features"] = [
            {"type": "Chain", "location": {"start": {"modifier": "UNKNOWN"}, "end": {"value": 312}}},
            {"type": "Active site", "location": {"start": {"value": 99}, "end": {"value": 99}}, "description": "Proton donor"},
        ]
        entry2 = parse_uniprot_entry(with_fuzzy)
        entry2 = filter_important_features(entry2)
        self.assertEqual(len(entry2.features), 1)
        self.assertEqual(entry2.features[0].location.start, 99)

    def test_extract_organism_code_skips_ag_and_vg_prefixes(self):
        entry = {
            "uniProtkbId": "PDC1_PETHY",
            "organism": {"taxonId": 4102},
            "uniProtKBCrossReferences": [
                {"database": "KEGG", "id": "ag:BAA99999"},
                {"database": "KEGG", "id": "vg:12345"},
            ],
        }
        self.assertEqual(extract_organism_code(entry), "pethy")


class TestEcodAndEcIndexing(unittest.TestCase):
    def test_ecod_index_resolves_numeric_tgroup_and_dotted_names(self):
        ecod_df = pd.DataFrame([
            {"uniprot_id": "P23368", "source_id": "P23368_F1", "domain_id": "nD1", "f_id": "2007.1.6.1", "range": "11-275"},
            {"uniprot_id": "P23368", "source_id": "P23368_F1", "domain_id": "nD2", "f_id": "375.1.1.-", "range": "280-400"},
            {"uniprot_id": "P99999", "source_id": "P99999_F1", "domain_id": "nD1", "f_id": "0.2007.1.6.1", "range": "1-100"},
        ])
        hierarchy_data = {
            "f_groups": {
                "2007.1.6.1": [
                    "a/b three-layered sandwiches",
                    "Flavodoxin-like (syn. example)",
                    "Class I GATase",
                    "Aminoacid dehydrogenase",
                    "malic",
                ]
            },
            "t_groups": {
                "375.1.1": ["beta barrels", "SH3-like", "SH3-related", "Tudor-like"]
            },
            "h_groups": {},
            "x_groups": {},
        }
        idx = EcodIndex(ecod_df=ecod_df, hierarchy_data=hierarchy_data)

        d_list = idx.get_domains_for_accession("P23368")
        self.assertEqual(len(d_list), 2)
        self.assertEqual(d_list[0].family_id, "2007.1.6.1")
        self.assertEqual(d_list[0].hierarchy.X, "Flavodoxin-like (syn. example)")  # dot preserved!
        self.assertEqual(d_list[0].hierarchy.F, "malic")

        # T-group with '-' F-group
        self.assertEqual(d_list[1].family_id, "375.1.1.-")
        self.assertEqual(d_list[1].hierarchy.T, "Tudor-like")
        self.assertEqual(d_list[1].hierarchy.F, "Unassigned")

        # Legacy 0.-prefixed numeric ID still decodes cleanly
        d_legacy = idx.get_domains_for_accession("P99999")
        self.assertEqual(d_legacy[0].family_id, "2007.1.6.1")
        self.assertEqual(d_legacy[0].hierarchy.A, "a/b three-layered sandwiches")

    def test_exact_ec_matching_blocks_substring_and_wildcard_overmatches(self):
        domains_df = pd.DataFrame([
            {"accession": "P00001", "organism_name": "OrgA", "domain_id": "nD1", "ec": "1.1.1.1", "A": "a", "X": "x", "H": "h", "T": "t", "F": "f", "range": "1-100", "length": 100, "f_id": "1.1.1.1"},
            {"accession": "P00002", "organism_name": "OrgB", "domain_id": "nD1", "ec": "1.1.1.10; 1.1.1.100", "A": "a", "X": "x", "H": "h", "T": "t", "F": "f", "range": "1-100", "length": 100, "f_id": "1.1.1.1"},
            {"accession": "P00003", "organism_name": "OrgC", "domain_id": "nD1", "ec": "11.1.1.1", "A": "a", "X": "x", "H": "h", "T": "t", "F": "f", "range": "1-100", "length": 100, "f_id": "1.1.1.1"},
            {"accession": "P00004", "organism_name": "OrgD", "domain_id": "nD1", "ec": "1x1x1x1", "A": "a", "X": "x", "H": "h", "T": "t", "F": "f", "range": "1-100", "length": 100, "f_id": "1.1.1.1"},
            {"accession": "P00005", "organism_name": "OrgE", "domain_id": "nD1", "ec": "1.1.1.2; 1.1.1.1", "A": "a", "X": "x", "H": "h", "T": "t", "F": "f", "range": "1-100", "length": 100, "f_id": "1.1.1.1"},
        ])
        ec_idx = EcProteinIndex(gene_mapper={}, domain_df=domains_df, ecod_accessions={"P00001", "P00005"})
        rows = ec_idx.get_domain_rows("1.1.1.1")
        self.assertEqual({r["accession"] for r in rows}, {"P00001", "P00005"})

        direct_rows = get_uniprot_from_ec("1.1.1.1", domains_df)
        self.assertEqual({r["accession"] for r in direct_rows}, {"P00001", "P00005"})

    def test_ec_protein_index_deduplicates_prioritizes_ecod_and_caps(self):
        gm = {
            "1.2.3.4:hsa": ["NO_ECOD_1", "ECOD_1", "ECOD_1"],
            "1.2.3.4:eco": ["ECOD_2"],
        }
        ec_idx = EcProteinIndex(gm, ecod_accessions={"ECOD_1", "ECOD_2"}, max_per_ec=2)
        accs = ec_idx.get_accessions("1.2.3.4")
        self.assertEqual([a["accession"] for a in accs], ["ECOD_1", "ECOD_2"])
        self.assertTrue(all(a["has_ecod"] for a in accs))


class TestCachingAndFallback(unittest.TestCase):
    def setUp(self):
        clear_uniprot_caches()

    def tearDown(self):
        clear_uniprot_caches()

    def test_fetch_uniprot_by_accession_caches_200_and_404_not_500(self):
        sample_json = {
            "primaryAccession": "P23368",
            "uniProtkbId": "MAOM_HUMAN",
            "organism": {"commonName": "Human", "taxonId": 9606},
            "features": [],
        }
        with patch("app.core.uniprot._http_get_json", return_value=(sample_json, 200, {})) as m:
            r1 = fetch_uniprot_by_accession("P23368")
            r2 = fetch_uniprot_by_accession("P23368")
            self.assertEqual(r1["primaryAccession"], "P23368")
            self.assertEqual(r2["primaryAccession"], "P23368")
            self.assertEqual(m.call_count, 1)  # Cached!

        # Transient error (status 0) must NOT be cached
        with patch("app.core.uniprot._http_get_json", return_value=(None, 0, {})) as m_err:
            self.assertIsNone(fetch_uniprot_by_accession("P_TRANSIENT"))
            self.assertIsNone(fetch_uniprot_by_accession("P_TRANSIENT"))
            self.assertEqual(m_err.call_count, 2)

    def test_fallback_prefers_reviewed_ecod_and_warms_accession_cache(self):
        uniprot_search_resp = {
            "results": [
                {
                    "primaryAccession": "Q_REV_NOECOD",
                    "uniProtkbId": "ENZ_YEAST",
                    "entryType": "UniProtKB reviewed (Swiss-Prot)",
                    "organism": {"scientificName": "Saccharomyces cerevisiae", "taxonId": 559292},
                    "features": [],
                    "uniProtKBCrossReferences": [{"database": "AlphaFoldDB", "id": "Q_REV_NOECOD"}],
                },
                {
                    "primaryAccession": "P_REV_ECOD",
                    "uniProtkbId": "ENZ_ARATH",
                    "entryType": "UniProtKB reviewed (Swiss-Prot)",
                    "organism": {"scientificName": "Arabidopsis thaliana", "taxonId": 3702},
                    "features": [],
                    "uniProtKBCrossReferences": [{"database": "AlphaFoldDB", "id": "P_REV_ECOD"}],
                },
            ]
        }
        with patch("app.core.uniprot._http_get_json", return_value=(uniprot_search_resp, 200, {})) as m:
            accs = list_accessions_for_ec(
                "9.9.9.9",
                gene_mapper={},
                ecod_accessions={"P_REV_ECOD"},
            )
            self.assertEqual([a["accession"] for a in accs], ["P_REV_ECOD", "Q_REV_NOECOD"])
            self.assertEqual(accs[0]["organism_code"], "ath")
            self.assertEqual(accs[1]["organism_code"], "sce")
            self.assertEqual(m.call_count, 1)

            # Subsequent direct fetch must hit the warmed cache (0 additional HTTP calls!)
            entry = get_single_uniprot_entry("P_REV_ECOD")
            self.assertIsNotNone(entry)
            self.assertEqual(entry.primary_accession, "P_REV_ECOD")
            self.assertEqual(m.call_count, 1)

    def test_get_pdb_structures_uses_valid_bcif_and_cif_urls(self):
        mock_entry = {
            "primaryAccession": "P_MOCK_PDB",
            "uniProtKBCrossReferences": [
                {
                    "database": "PDB",
                    "id": "2C5Q",
                    "properties": [
                        {"key": "Method", "value": "X-ray"},
                        {"key": "Resolution", "value": "2.10 A"},
                        {"key": "Chains", "value": "A/B=1-400"},
                    ],
                }
            ],
        }
        async def _sync_to_thread(fn, *args, **kwargs):
            return fn(*args, **kwargs)

        viewer = MetabolicViewer.__new__(MetabolicViewer)
        with patch("app.core.viewer.fetch_uniprot_by_accession", return_value=mock_entry), \
             patch("app.core.viewer.asyncio.to_thread", side_effect=_sync_to_thread):
            coro = viewer.get_pdb_structures("P_MOCK_PDB")
            try:
                coro.send(None)
                self.fail("Expected get_pdb_structures to complete synchronously")
            except StopIteration as stop:
                res = stop.value

        self.assertNotIn("error", res)
        self.assertEqual(res["total"], 1)
        self.assertEqual(len(res["pdb_entries"]), 1)
        entry = res["pdb_entries"][0]
        self.assertEqual(entry["pdb_id"], "2C5Q")
        self.assertEqual(entry["bcif_url"], "https://www.ebi.ac.uk/pdbe/entry-files/download/2c5q.bcif")
        self.assertFalse("files.rcsb.org" in entry["bcif_url"] and ".bcif" in entry["bcif_url"])
        self.assertEqual(entry["structure_url"], "https://files.rcsb.org/download/2C5Q.cif")

    def test_get_pdb_structures_filters_resolution_dedups_chains_and_sorts_largest_first(self):
        mock_entry = {
            "primaryAccession": "P_MOCK_RANK",
            "uniProtKBCrossReferences": [
                # Excluded: resolution > 5.0 A
                {
                    "database": "PDB",
                    "id": "9BAD",
                    "properties": [
                        {"key": "Method", "value": "EM"},
                        {"key": "Resolution", "value": "5.10 A"},
                        {"key": "Chains", "value": "A/B/C/D/E=1-500"},
                    ],
                },
                # Excluded: non-numeric resolution (NMR)
                {
                    "database": "PDB",
                    "id": "8NMR",
                    "properties": [
                        {"key": "Method", "value": "NMR"},
                        {"key": "Resolution", "value": "-"},
                        {"key": "Chains", "value": "A=1-200"},
                    ],
                },
                # Included at 5.00 A boundary, 2 chains (worse resolution than 2FIN)
                {
                    "database": "PDB",
                    "id": "5BND",
                    "properties": [
                        {"key": "Method", "value": "X-ray"},
                        {"key": "Resolution", "value": "5.00 A"},
                        {"key": "Chains", "value": "A/B=1-400"},
                    ],
                },
                # Included: 2 chains, finer resolution 1.80 A -> wins 2-chain bucket
                {
                    "database": "PDB",
                    "id": "2FIN",
                    "properties": [
                        {"key": "Method", "value": "X-ray"},
                        {"key": "Resolution", "value": "1.80 A"},
                        {"key": "Chains", "value": "A/B=1-400"},
                    ],
                },
                # Included: 1 chain, ultra-fine 1.10 A -> ranks AFTER 2-chain & 4-chain complexes
                {
                    "database": "PDB",
                    "id": "1MON",
                    "properties": [
                        {"key": "Method", "value": "X-ray"},
                        {"key": "Resolution", "value": "1.10 A"},
                        {"key": "Chains", "value": "A=1-400"},
                    ],
                },
                # Included: 4 chains, 3.20 A -> largest chain_count, must be first!
                {
                    "database": "PDB",
                    "id": "4TET",
                    "properties": [
                        {"key": "Method", "value": "EM"},
                        {"key": "Resolution", "value": "3.20 Å"},
                        {"key": "Chains", "value": "A/B/C/D=1-400"},
                    ],
                },
                # Included: 4 chains, also 3.20 A, PDB ID '4ALP' < '4TET' tie-breaker
                {
                    "database": "PDB",
                    "id": "4ALP",
                    "properties": [
                        {"key": "Method", "value": "EM"},
                        {"key": "Resolution", "value": "3.20 A"},
                        {"key": "Chains", "value": "A/B/C/D=1-400"},
                    ],
                },
            ],
        }
        async def _sync_to_thread(fn, *args, **kwargs):
            return fn(*args, **kwargs)

        viewer = MetabolicViewer.__new__(MetabolicViewer)
        with patch("app.core.viewer.fetch_uniprot_by_accession", return_value=mock_entry), \
             patch("app.core.viewer.asyncio.to_thread", side_effect=_sync_to_thread):
            coro = viewer.get_pdb_structures("P_MOCK_RANK")
            try:
                coro.send(None)
                self.fail("Expected get_pdb_structures to complete synchronously")
            except StopIteration as stop:
                res = stop.value

        self.assertNotIn("error", res)
        entries = res["pdb_entries"]
        self.assertEqual(res["total"], 3)
        # Sorted by (-chain_count, resolution, pdb_id)
        self.assertEqual([e["pdb_id"] for e in entries], ["4ALP", "2FIN", "1MON"])
        self.assertEqual([e["chain_count"] for e in entries], [4, 2, 1])
        self.assertEqual([e["resolution"] for e in entries], [3.20, 1.80, 1.10])


class TestProductionDatasetContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.viewer = MetabolicViewer()

    def test_expanded_gene_mapper_coverage_and_hygiene(self):
        sim_ecs = set()
        for v in self.viewer.df["ec_list"].dropna():
            for e in str(v).split(","):
                e = e.strip()
                if e:
                    sim_ecs.add(e)

        gm_ecs = {k.split(":", 1)[0] for k in self.viewer.gene_mapper}
        coverage = len(sim_ecs & gm_ecs) / len(sim_ecs)
        self.assertGreaterEqual(coverage, 0.90, f"Expected >=90% EC coverage, got {coverage:.3%}")

        # No bogus 2-letter KEGG auxiliary prefixes ('ag', 'vg')
        bad_orgs = {k.split(":", 1)[1] for k in self.viewer.gene_mapper if len(k.split(":", 1)[1]) < 3}
        self.assertEqual(bad_orgs, set(), f"Found invalid short organism codes: {bad_orgs}")

        # Per-EC cap and deduplication
        for ec, items in self.viewer.ec_index.accessions_by_ec.items():
            self.assertLessEqual(len(items), 12, f"EC {ec} exceeds cap with {len(items)} accessions")
            acc_ids = [i["accession"] for i in items]
            self.assertEqual(len(acc_ids), len(set(acc_ids)), f"Duplicate accessions in EC {ec}")

    def test_previously_missing_key_ecs_resolve_locally(self):
        # These ECs were all missing in the old eco/hsa/mja-only mapper!
        for ec in ["4.1.1.1", "2.3.1.86", "3.5.1.5", "3.2.1.26", "1.4.7.1", "2.5.1.32", "2.7.11.1"]:
            res = self.viewer.list_ec_accessions(ec)
            self.assertNotIn("error", res)
            self.assertGreater(len(res["data"]), 0, f"EC {ec} should resolve locally")
            self.assertLessEqual(len(res["data"]), 12, f"EC {ec} should be cleanly capped")

    def test_ecod_hierarchy_decodes_previously_numeric_domains(self):
        # P0AEK2 (1.1.1.100:eco) previously rendered raw '0.2003.1.1.69' with empty family_id
        doms = self.viewer.ecod_index.get_domains_for_accession("P0AEK2")
        self.assertEqual(len(doms), 1)
        self.assertEqual(doms[0].family_id, "2003.1.1.69")
        self.assertEqual(doms[0].hierarchy.A, "a/b three-layered sandwiches")
        self.assertEqual(doms[0].hierarchy.X, "Rossmann-like")
        self.assertEqual(doms[0].hierarchy.F, "adh_short_C2")

        # P23368 (1.1.1.38:hsa) retains full hierarchy + numeric family_id
        doms_hsa = self.viewer.ecod_index.get_domains_for_accession("P23368")
        self.assertEqual(len(doms_hsa), 3)
        self.assertEqual(doms_hsa[0].family_id, "2007.1.6.1")
        self.assertEqual(doms_hsa[0].hierarchy.F, "malic")

    def test_ec_data_endpoint_exact_matching_on_production_domains(self):
        # 1.1.1.1 is absent from domains.csv; previously str.contains falsely matched 1.1.1.100/101/145
        coro_empty = self.viewer.get_ec_data("1.1.1.1")
        try:
            coro_empty.send(None)
            self.fail("Expected get_ec_data to complete synchronously")
        except StopIteration as stop:
            res_empty = stop.value
        self.assertNotIn("error", res_empty)
        self.assertEqual(res_empty["total"], 0)
        self.assertEqual(res_empty["data"], [])

        # 1.1.1.38 is present in domains.csv and returns >3 records (arbitrary 3-row cap removed)
        coro_hit = self.viewer.get_ec_data("1.1.1.38")
        try:
            coro_hit.send(None)
            self.fail("Expected get_ec_data to complete synchronously")
        except StopIteration as stop:
            res_hit = stop.value
        self.assertNotIn("error", res_hit)
        self.assertGreater(res_hit["total"], 3)
        self.assertEqual(res_hit["total"], len(res_hit["data"]))


if __name__ == "__main__":
    unittest.main()
