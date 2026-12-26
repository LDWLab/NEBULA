# Interface overview

A tour of every control that is always on screen. Viewer-specific controls are explained on each [viewer page](view-metabolome-records.md).

---

## The top bar (search dock)

![The expanded search dock](images/ui-dock-expanded.png "The search dock, opened. Numbered items are explained below.")

1. **Colour dot.** The colour of this query in every viewer. Click it to choose another colour.
2. **Mode selector.** `Cmpd` (compound), `Rxn` (reaction), `EC` (enzyme class) or `Cmpds` (a set of compounds). See [Search modes](feature-search.md).
3. **Source → Target.** In `Cmpd` mode, **Target** is required and **Source** is optional.
4. **Result count and eye.** After a search, the green number is how many reactions the query returned. The eye shows or hides just that query.
5. **Add query.** Adds another row so you can compare searches.
6. **Explore.** Runs the search now. (If you only choose a target, NEBULA starts automatically after about one second.)
7. **Icon group.** Described below.

### Icons in the top bar

<nebula-key view="dock"></nebula-key>

Other top-bar behaviour:

- The **NEBULA logo** clears the current results and returns to the start screen (once you have results).
- <kbd>Ctrl</kbd>+<kbd>K</kbd> or <kbd>Cmd</kbd>+<kbd>K</kbd> opens or closes the dock; <kbd>Esc</kbd> closes it.
- The green badge with a pulsing dot is the number of reactions currently displayed.

---

## The view switcher (bottom centre)

| Tab | Viewer |
|---|---|
| **Metabolome Records** | [table of reactions](view-metabolome-records.md) |
| **Path Finder** | [minimal Paths to your target](view-path-finder.md) |
| **Metabolic Map** | [KEGG global map](view-metabolic-map.md) |
| **Reaction Network** | [hypergraph by generation](view-reaction-network.md) |
| **Split / Single** | [show two viewers side by side](feature-split-view.md) |

The switcher only appears once you have results.

---

## The Help button (bottom right)

- **Quick Help:** a short, step-by-step explanation of the viewer you are looking at, with the symbols drawn right in the card. (Only after a search.)
- **Documentation:** this guide, opened on the page for the current viewer.
- **Guided tour:** the full introduction to NEBULA.
- **Display zoom:** the **−** and **+** buttons scale text and interface sizing across NEBULA (including the documentation, tour, Quick Help, Key pop-ups, and panels). Click the percentage to reset to 100%. NEBULA remembers your choice.

---

## Messages you may see

| Message | Meaning |
|---|---|
| **Tracing paths…** | A search is running. |
| **Search Error** (red card) | The query failed, usually because an ID was not found. |
| **Showing Path 3 → L-Glutamate · 7 reactions** (chip at the top) | You selected something in Path Finder while *Linked* is on, so the other viewers show only those reactions. Use **Open in Path Finder** to go back, or **×** to show everything again. See [Linked selection](feature-linked-selection.md). |
| Red **N deleted** badge | You deleted rows in Metabolome Records. Click it to restore them. |

---

## Settings & themes

The **Settings** gear icon in the top bar opens **Display zoom** and the six colour themes (the palette icon at the top of the documentation also switches themes). Every viewer, key, tour card and documentation page follows the theme. See [Themes and accessibility](feature-themes-accessibility.md).
