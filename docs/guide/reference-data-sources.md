# Data sources and provenance

NEBULA joins several databases. Some are bundled with the server as fixed tables so results are reproducible; others are fetched on demand. This page lists what is where, so you know what to cite and what needs an internet connection.

> **Note:** Counts below describe the data bundled with the release this guide was written for. They will change as NEBULA is updated.

---

## Metabolic layer (bundled, fixed)

| Data | Content | Source |
|---|---|---|
| **Reactions** | **13,344** directed reaction rows (**8,432** forward, **4,912** reverse; **9,671** distinct reaction IDs and **10,780** reaction labels). Each keeps its full reactant and product sets, direction, `source`, `coenzyme`, EC list (**6,487** EC-annotated rows spanning **3,870** unique ECs), and the generation of reactants and products. Row sources: `KEGG` (**7,718**), `KEGG (Modified)` (**5,580**, `_v` variants with explicit cofactors), and `Manual` (**46** curated steps, e.g., iron-sulfur cluster synthesis). | KEGG [[1]](references.md#ref-1) |
| **Compounds and generations** | **4,315** rows with a generation each (**67** seed entries at generation 0; max generation 100): **4,245** `C#####` compounds, **69** `Z#####` cofactor roles, and **1** special entry (`MeCobamineCofactor`, generation 58). Across the **8,558** hypergraph compound nodes, **4,315** (**50.42%**) are reachable and **7,567** (**56.71%**) reaction edges are fireable. | KEGG [[1]](references.md#ref-1); network expansion of Goldford *et al.* [[9]](references.md#ref-9) |
| **Cofactor list** | **20** metal ions and iron-sulfur clusters treated as always available in searches. | NEBULA |
| **KEGG global map** | The global metabolism map (`ko01100`): **1,687** SVG-aligned compound positions, **3,933** precomputed fallback coordinates, background lines, and pathway-region geometry. | KEGG [[1]](references.md#ref-1) |

All reactions are treated as reversible in the expansion, and every reaction is stored in both directions. NEBULA computes **mechanistic reachability**, not thermodynamic or kinetic feasibility [[9]](references.md#ref-9)[[10]](references.md#ref-10).

---

## Enzymatic layer

| Data | How it is used | Where it comes from |
|---|---|---|
| **EC to proteins** | A tiered table of **22,004** `EC:organism` pairs linking **3,516 of 3,870 EC numbers (90.85%)** to **21,222** UniProt accessions across **2,422** organisms, prioritizing core trio organisms (`eco`, `hsa`, `mja`), **38** model organisms, reviewed Swiss-Prot records, and ECOD-annotated entries (with a live UniProtKB fallback for the remaining **354** orphan ECs). | UniProtKB (Swiss-Prot + TrEMBL), KEGG organism mappings, and ECOD cross-matching, bundled |
| **Protein records and sites** | Protein name, organism, sequence length, residue-level **Active site** and **Binding site** features, and ligand names. | UniProt [[2]](references.md#ref-2), **fetched live** (cached in memory); ligands use ChEBI identifiers [[15]](references.md#ref-15) |
| **Domains** | **733,875** ECOD domain assignments across **410,427** UniProt entries (plus **14,751** curated rows across **7,240** accessions in `domains.csv`), with residue ranges, numeric family IDs, and A/X/H/T/F hierarchy lookup (**11,885** F-groups and **2,248** T-groups; **99.77%** resolved). | ECOD **v295.2** [[5]](references.md#ref-5), bundled |
| **3D structures (PDB & AlphaFold)** | Qualifying experimental PDB complexes (`<= 5.0` Å resolution, largest chain count prioritized) are loaded first when available; AlphaFold models (with per-residue and per-domain pLDDT scores) serve as automatic fallback and manual toggle. | PDB [[3]](references.md#ref-3) & AlphaFold Database [[4]](references.md#ref-4), **fetched live**, shown with Mol\* [[14]](references.md#ref-14) |

Other databases the manuscript connects to include the Mechanism and Catalytic Site Atlas (M-CSA) [[6]](references.md#ref-6). Experimental PDB entries provide direct ligand and oligomeric assembly context where available (`<= 5.0` Å), while AlphaFold DB ensures structural coverage and confidence assessment (pLDDT) when no qualifying PDB structure exists.

---

## Database versions, access modes, and snapshot dates

| Resource | Bundled Snapshot / Live Endpoint | Access Mode | Details |
|---|---|---|---|
| **KEGG** (`simulations.csv`, `kegg_pos_svg.json`, `kegg_fallback_positions.json`, `map01100.conf`, `map01100_bg_*.svg`, `rest.kegg.jp`) | Reactions snapshot Jan–May 2025; map layout & fallback coordinates bundled; live `rest.kegg.jp` / `genome.jp` | Bundled + live on demand | Core reaction table and `ko01100` layout are fixed on disk; reaction definitions and diagrams load live when expanding a row. |
| **Network expansion** (`generations.csv`, `cofactors.csv`) | Snapshot Jan–Mar 2025 | Bundled | Precomputed `modified_generation` (0–100), 67 gen-0 seeds, and 20 always-available cofactors. |
| **ECOD** (`ecod_domains.csv`, `domains.csv`, `ecod_hierarchy.json`) | **ECOD v295.2** (pulled monthly from the latest ECOD release) | Bundled | 733,875 domain assignments and A/X/H/T/F hierarchy tables indexed in memory at startup. |
| **UniProtKB** (`gene_mapper.json`, `rest.uniprot.org`) | `gene_mapper.json` rebuilt Feb–Sep 2026; live UniProtKB REST API v2 | Hybrid (bundled index + live REST) | 22,004 pre-ranked `EC:organism` keys; protein entries, features, ChEBI ligands, and PDB cross-references load live into a 6 h TTL cache. |
| **Protein Data Bank** (`files.rcsb.org`, `www.ebi.ac.uk/pdbe`) | Live RCSB `.cif` / PDBe `.bcif` via UniProt xrefs | Live on demand | Filtered to `<= 5.0` Å resolution and ranked by largest `chain_count` first. |
| **AlphaFold DB** (`alphafold.ebi.ac.uk`) | Live AlphaFold DB prediction API + `plddtDocUrl` | Live on demand in browser | Automatic fallback when no qualifying PDB exists, or manually toggled via **AFDB**; supplies per-residue and per-domain pLDDT. |
| **PDBe Mol\*** | `pdbe-molstar@3.3.0` | Pinned CDN asset | Exact version pinned in `frontend/index.html` for reproducible 3D rendering. |

---

## Fetched on demand (needs internet)

| When | What | From |
|---|---|---|
| Expanding a row | KEGG reaction definition | KEGG, requested by the NEBULA server |
| Expanding a row | KEGG reaction drawing | KEGG website (genome.jp), loaded by your browser |
| Opening the Protein Domain Viewer | Protein records, features, and PDB cross-references | UniProt, requested by the NEBULA server |
| Protein 3D view | PDB coordinate file (`.bcif` / `.cif`) or AlphaFold structure & pLDDT JSON | PDBe / RCSB / AlphaFold Database, loaded by your browser |
| Page load | Fonts and the Mol\* (`pdbe-molstar@3.3.0`) library | Public CDNs |

The metabolic searches, Path Finder, Reaction Network and Metabolic Map use only data on the NEBULA server.

---

## Long-term maintenance and update plan

NEBULA separates **fixed, versioned bundled tables** on the server from **live molecular annotations** fetched on demand:

1. **Monthly ECOD domain updates:** Because ECOD domain definitions are bundled locally, NEBULA pulls the latest ECOD release **monthly** (currently synchronized with **ECOD v295.2**) to incorporate new domains and classification updates using the repository's reproducible build scripts (`scripts/build_ecod_hierarchy.py`, `scripts/build_gene_mapper.py`).
2. **Always-current live annotations:** Queries to UniProtKB (REST v2), the Protein Data Bank (RCSB/PDBe), AlphaFold DB, and KEGG reaction definitions/diagrams are fetched live on demand, so they automatically reflect the latest upstream releases without manual intervention.
3. **Bundled table curation & reproducibility:** Core metabolic tables (`simulations.csv`, `generations.csv`, `cofactors.csv`, `kegg_pos_svg.json`, `kegg_fallback_positions.json`, `map01100.conf`) are maintained as fixed versioned snapshots so analyses remain reproducible; discrepancies identified in the network expansion or bundled mappings are corrected in tagged releases.
4. **Hosting, local deployment & 5-year support:** The official NEBULA server is hosted on-premises at the Georgia Institute of Technology and actively supported for **at least five years**, with full documentation and Docker Compose support for local deployment on Unix and Windows systems.
5. **Automated verification & reliability audits:** Releases are checked with backend unit/contract tests, frontend unit tests, documentation integrity/contrast checks, and end-to-end UI checks; live queries are guarded by bounded TTL caching, retry/backoff handling, and automatic PDB-to-AFDB fallback (`scripts/analyze_model_reliability.py --fetch-live` supports periodic batch audits of structural coverage and pLDDT confidence).

---

## Reproducibility

- The same query on the same NEBULA release always returns the same reactions and Paths.
- Path enumeration is deterministic and ordered shortest-first.
- Save a [session](feature-sessions.md) as supplementary data to preserve exactly what you saw.
- Cite the release or the date of use together with the preprint ([How to cite](references.md#how-to-cite)).

---

## Software

The server and the code are open source under the MIT licence: https://github.com/LDWLab/NEBULA. The public server is hosted at the Georgia Institute of Technology at https://nebula.chemistry.gatech.edu/.
