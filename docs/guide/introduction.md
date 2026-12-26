# What is NEBULA?

**NEBULA** stands for **N**etwork of **E**nzymatic **B**iochemical **U**nits, **L**inks, and **A**ssociations. It is a web server for exploring metabolism and the enzymes that run it, in one place and with one consistent picture.

Pick a compound, a reaction or an enzyme. NEBULA shows you every reaction involved, the routes that make a compound from simple starting materials, and, for each reaction, the enzymes, protein domains and 3D structures behind it [[1]](references.md#ref-1)[[2]](references.md#ref-2)[[3]](references.md#ref-3)[[4]](references.md#ref-4)[[5]](references.md#ref-5).

> **Preprint note:** NEBULA is described in a preprint that has not yet been peer reviewed. See [How to cite](references.md#how-to-cite).

---

## Why another metabolism viewer?

Pathway maps such as KEGG show *which* reactions are connected, but not how many molecules each reaction needs, which substrates must be present together, or which enzyme fold does the chemistry [[1]](references.md#ref-1). Stoichiometric models capture the chemistry but rarely connect to enzyme structure [[7]](references.md#ref-7)[[8]](references.md#ref-8).

NEBULA joins the two:

- **Every reaction is kept whole.** All substrates and all products stay together, with their stoichiometry, as one hyperedge ([Hypergraphs and stoichiometry](concept-hypergraph.md)).
- **Every compound has a generation.** Starting from a fixed set of seed compounds, the network is expanded step by step, and each compound is labelled with the step at which it first becomes reachable ([Generations](concept-generations.md)) [[9]](references.md#ref-9).
- **Every Path is complete.** A route to your target is only drawn if every reaction in it can actually run ([AND-OR logic and Paths](concept-and-or-paths.md)).
- **Every reaction leads to an enzyme.** From an EC number you can go to proteins, ECOD domains, active and binding sites, and 3D structures (experimental PDB complexes when available at `<= 5.0` Å, with AlphaFold DB models and pLDDT confidence scores as fallback) ([Protein Domain Viewer](view-protein-domains.md)).

### How NEBULA relates to other tools

- **Pathway databases and viewers** such as MetaCyc, Reactome, iPath, Escher and Pathway Tools organise reactions into curated, named maps and draw them well [[19]](references.md#ref-19)[[20]](references.md#ref-20)[[21]](references.md#ref-21)[[22]](references.md#ref-22)[[23]](references.md#ref-23). NEBULA keeps the familiar KEGG map as one viewer ([Metabolic Map](view-metabolic-map.md)) but rebuilds the data underneath as a stoichiometrically valid hypergraph.
- **Network expansion** work shows what a seed set can reach [[24]](references.md#ref-24)[[25]](references.md#ref-25), and MANET placed protein fold ages on KEGG maps [[26]](references.md#ref-26). NEBULA adds the *inverse* operation, tracing back from a compound through every minimal route, and links each reaction to domain-resolved enzymes.

---

## The four viewers

NEBULA shows one search in several **viewers**. They are different projections of the same data, and they stay in sync.

| Viewer | What it answers | Page |
|---|---|---|
| **Metabolome Records** | What exactly are the reactions, with their equations, generations and enzymes? | [Metabolome Records](view-metabolome-records.md) |
| **Path Finder** | How many different ways can this compound be made, and what does each look like? | [Path Finder](view-path-finder.md) |
| **Metabolic Map** | Where do these compounds sit on the familiar KEGG global map? | [Metabolic Map](view-metabolic-map.md) |
| **Reaction Network** | How do reactants, enzymes and products connect, generation by generation? | [Reaction Network](view-reaction-network.md) |

A fifth tool, the **Protein Domain Viewer**, opens from any EC number: see [Protein Domain Viewer](view-protein-domains.md).

---

## The screen at a glance

- **Top bar (search dock):** where you search, add queries, hide cofactors, import or export a session, and open **Settings** (Display zoom and themes).
- **Canvas:** the viewer you are in.
- **View switcher (bottom centre):** switch viewer, or split the screen in two.
- **Help button (bottom right):** documentation, Quick Help for the current viewer, the guided tour, and the **Display zoom** control.
- **Key button (inside each viewer):** a pop-up that explains every symbol the viewer draws.

![The NEBULA start screen](images/ui-landing.png "The start screen. Numbered items are explained in the list below.")

1. The search dock. Click it or press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>Cmd</kbd>+<kbd>K</kbd> on a Mac).
2. **Take a quick tour** starts the guided tour.
3. The Help button.

---

## Where to go next

- New here? Follow the [5-minute quick start](quick-start.md).
- Not sure what a shape or colour means? Open the [symbol cheat sheet](symbols-cheat-sheet.md) or press the **Key** button in any viewer.
- Want the science behind it? Start with [Generations](concept-generations.md).
- Need to cite NEBULA? See [References](references.md).
