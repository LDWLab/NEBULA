# Protein Domain Viewer

The **Protein Domain Viewer** takes you from a reaction to the *machinery that carries it out*: which proteins catalyse it, which independently folded **domains** they are built from, which residues are catalytic or bind a ligand, and what the protein looks like in 3D.

Together with the metabolic viewers, it gives you a single path from "this compound" to "this reaction" to "this enzyme" to "this fold". The manuscript uses it to study how a small set of ancient folds supports the metabolic core [[16]](references.md#ref-16)[[18]](references.md#ref-18).

---

## Opening it

- In [Metabolome Records](view-metabolome-records.md), click a blue **EC** button.
- In [Reaction Network](view-reaction-network.md), click an EC ellipse and choose **Open Protein Viewer** in the Selection panel (or **right-click an EC ellipse** and choose **Protein Viewer**).

A large window opens, titled *Protein Domain Information*. Close it with the **×** or by pressing <kbd>Esc</kbd>.

---

## The screen

![Protein Domain Viewer](images/protein-overview.png "The Protein Domain Viewer for an enzyme class. Numbered items are explained below.")

1. **Header.** The EC number and basic facts about the selected protein (**Accession**, **Organism**, **Length**, **Features**, **Domains**).
2. **Protein selector.** Choose among the proteins known for this EC number, listed by UniProt entry name, accession and organism code.
3. **Sequence bar.** The whole chain from residue 1 to the end, with domains, binding sites and active sites drawn on it.
4. **Domain cards.** One card per domain, showing residue ranges, site count, ECOD family ID, A/X/H/T/F hierarchy, and (when viewing an AlphaFold model) its per-domain **Avg pLDDT** badge.
5. **3D structure.** The experimental **PDB** complex (when available at `<= 5.0` Å) or the **AlphaFold** model fallback, coloured to match the bar and cards—or by **pLDDT confidence** for AlphaFold models.
6. **Buttons:** Key, **Export as SVG**, **Open in UniProt**.

---

## From a reaction to a protein: how the links work

The links between reaction, enzyme, protein and domain are **many-to-many** [[1]](references.md#ref-1)[[2]](references.md#ref-2):

- one reaction can have several EC numbers;
- one EC number can correspond to many genes in an organism, and to many organisms;
- one gene can encode a multifunctional enzyme with more than one EC number.

NEBULA follows these links: **EC number → ranked UniProt accessions (per organism) → UniProt features & PDB cross-references / AlphaFold model → ECOD domains and residue ranges**.

1. **Tiered EC-to-protein index (`EcProteinIndex`):** For **3,516 of 3,870** EC numbers (**90.85%**), NEBULA looks up pre-ranked candidate UniProt accessions from its bundled mapping (`gene_mapper.json`, **22,004** `EC:organism` pairs across **21,222** accessions), prioritizing:
   - the core trio across all three domains of life (`eco`, `hsa`, `mja`),
   - **38** model organisms across Eukarya, Bacteria, and Archaea,
   - reviewed Swiss-Prot records before AlphaFold-backed TrEMBL entries, and
   - accessions with ECOD domain annotations first (capped at **12** per EC).
2. **Live UniProtKB fallback:** For the remaining **354** orphan ECs (**9.15%**) not in the local index, NEBULA queries UniProtKB live in three tiers (`ec:{EC} AND reviewed:true` → `ec:{EC} AND database:alphafolddb` → broad `ec:{EC}`), caching entries in memory.
3. **Sites and ligands:** From each UniProt record, NEBULA extracts **Active site** and **Binding site** features along with ChEBI ligand names [[15]](references.md#ref-15), and joins them to **ECOD** domain ranges (`733,875` assignments) and A/X/H/T/F hierarchy names (`ecod_hierarchy.json`, **99.77%** resolved at T/F level) [[5]](references.md#ref-5).
4. **PDB first with AlphaFold fallback:** NEBULA queries UniProt's PDB cross-references [[3]](references.md#ref-3), keeps experimental structures with resolution **`<= 5.0` Å**, selects the representative with the **largest number of chains** first (finest resolution as tie-breaker), and falls back automatically to the **AlphaFold Database** model [[4]](references.md#ref-4) whenever no qualifying PDB structure exists.

When you open the viewer, the list of proteins appears straight away. The first protein loads immediately and the others load in the background; a counter such as `3/12` shows progress.

---

## The sequence bar

Residues are laid out left to right, from residue 1 to the length of the chain.

| Symbol | Meaning |
|---|---|
| ![](sym:pv-domain) | **Coloured block: ECOD domain** [[5]](references.md#ref-5). Its position and width are its residue range. Each domain keeps its colour in the bar, in its card and in the 3D view. Click a block to select that domain. |
| ![](sym:pv-binding) | **Red bar: binding site.** UniProt annotates these residues as binding a ligand: a substrate, product, cofactor, prosthetic group or metal ion [[2]](references.md#ref-2)[[15]](references.md#ref-15). |
| ![](sym:pv-active) | **Amber bar: active site (catalytic).** Residues that take part directly in catalysis, for example by transferring a proton, forming a transient covalent intermediate or stabilising a reaction intermediate. |

Hover a site for its type and residue numbers. The legend under the bar lists every domain and whether binding or active sites are present.

> **Note:** Binding sites are drawn on the bar a little taller than active sites. Where both overlap a domain, the amber active-site mark is on top.

---

## Domain cards

Each card describes one ECOD domain:

![](sym:pv-segments)

- **Domain name** (for example `nD1`), a colour square, and a link icon to the domain's page at ECOD.
- **Residue ranges.** If the domain is made of disconnected pieces of the chain, a chip appears for each (`6–70`, `131–230` …) and a **segments** badge tells you how many. Click a chip to focus that piece in 3D.
- **Sites tag** (for example *3 sites*): how many annotated binding or active sites fall inside the domain.
- **Family tag** (yellow-orange): the ECOD family number.
- **Per-domain Avg pLDDT badge** (shown whenever **AFDB** is active and confidence scores have loaded): displays the mean per-residue pLDDT across all unique residue positions in that domain (deduplicating residues across discontinuous multi-segment ranges) and is colour-coded by confidence band (dark blue `>= 90`, light blue `70–<90`, yellow `50–<70`, orange `< 50`).
- **Hierarchy badges**, one per ECOD level.

### The ECOD hierarchy

ECOD classifies each independently folded region of a protein chain into a hierarchy that terminates in families [[5]](references.md#ref-5):

<nebula-key view="protein"></nebula-key>

Each badge is followed by the ECOD name at that level (for example *alpha arrays* at A, *L-aspartase N-terminal domain-like* at X, H and T, and *Lyase_1* at F). The amber family tag is the numeric ECOD family id; its first number is the **X-group**, which is how the manuscript refers to folds, for example the Rossmann-like X-group 2003 [[16]](references.md#ref-16).

### Why this matters

Because ECOD divides a protein *chain* into *domains*, NEBULA can tell you **which** domain carries out the catalysis, not just which protein. Comparing proteins for the same reaction then shows whether the same function is done by a conserved domain architecture, by different arrangements of related domains, or by structurally unrelated solutions.

---

## The 3D structure

By default, NEBULA loads the highest-priority **experimental PDB structure** (`<= 5.0` Å resolution, ranked by largest chain count first and finest resolution second) via PDBe `.bcif` or RCSB `.cif` [[3]](references.md#ref-3), and falls back automatically to the **AlphaFold** prediction [[4]](references.md#ref-4) when no qualifying PDB structure exists. Use the **PDB / AFDB** toggle beside **3D Structure** to switch manually between experimental and predicted structures for the current protein (your manual choice is preserved for that accession), and use the adjacent dropdown in **PDB** mode to inspect alternative assemblies (`PDB ID · chains · resolution Å`). Structures are rendered with **Mol\*** [[14]](references.md#ref-14) as a cartoon.

- Each domain is coloured as in the sequence bar.
- **Binding-site residues are red** and **active-site residues are amber**, drawn over the domain colour.
- Residues outside any domain are grey.
- Click a **domain card**, a **range chip** or a **block** in the bar and the camera focuses on those residues.
- Use the mouse as in any Mol\* viewer: drag to rotate, scroll to zoom, right-drag to pan.

When viewing an **AlphaFold** model (**AFDB**), confidence scores are fetched automatically so every domain card shows its **Avg pLDDT** badge. Switch **Color by → pLDDT confidence** beside the **AFDB / PDB** toggle to colour the 3D cartoon by per-residue confidence: the legend beside **3D Structure** shows dark blue for very high confidence (`>= 90`), light blue for confident (`70–<90`), yellow for low (`50–<70`), and orange for very low (`< 50`), together with the whole-protein **Avg pLDDT** chip. Select **Domains and sites** to restore domain and site colours. pLDDT measures local prediction confidence, not confidence in the relative positions of domains.

The background follows the NEBULA theme.

### If the structure does not load

| Message | Meaning |
|---|---|
| *Checking available 3D structures…* | Waiting for the backend PDB lookup to resolve before rendering. |
| *Loading 3D structure…* | Fetching coordinates from PDBe / RCSB or AlphaFold DB; wait a moment. |
| *No PDB structure available* / *No AlphaFold structure available* | No qualifying entry exists in the selected source for this accession. |
| *Failed to load structure* | A network problem, or the 3D library could not be loaded. Check your connection. |
| *Data Error* | No protein data is available for this EC number. |

---

## Exporting

- **Export as SVG** (download icon) saves a publication-ready landscape vector figure combining the sequence bar (domains, binding sites, active sites), grouped domain cards with ECOD hierarchy badges (and per-domain Avg pLDDT badges & legend in AFDB mode), and an embedded snapshot of the current 3D Mol\* structure.
- **Open in UniProt** (link icon) opens the selected entry on the UniProt website.

---

## Limits

- Experimental PDB entries cover only a subset of EC-mapped enzymes and may reflect specific constructs or bound ligands; AlphaFold models provide uniform coverage when no qualifying (`<= 5.0` Å) PDB entry exists, but lack bound ligands and conformational ensembles [[3]](references.md#ref-3)[[4]](references.md#ref-4).
- Residue-level annotation in UniProt is uneven, so some proteins show few or no sites even though they have them in reality [[2]](references.md#ref-2).
- The primary EC-to-protein lists come from a curated mapping shipped with NEBULA (covering 90.85% of simulation ECs), with live UniProtKB fallback for remaining orphan ECs; protein records, PDB cross-references, and structures are fetched live.

See [FAQ and limitations](reference-limitations-faq.md).
