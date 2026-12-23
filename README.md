# NEBULA: Network of Enzymatic Biochemical Units, Links, and Associations

NEBULA is a web server for exploring metabolism together with the enzymes that run it. It keeps every reaction whole (all substrates and products, with stoichiometry) as a hypergraph, orders compounds by the generation of a network expansion from a seed set, finds every minimal route to a compound, and links each reaction to enzymes, protein domains, and 3D structures (KEGG, UniProt, ECOD v295.2, PDB, and AlphaFold DB).

- **Public server:** https://nebula.chemistry.gatech.edu/
- **Preprint (not peer reviewed):** Banerjee, B., Smith, D. E., Goldford, J., Williams, L. D. & Petrov, A. S. *NEBULA: A webserver to analyze protein function and domain structure in stoichiometric metabolic contexts.* SSRN 7549379, https://ssrn.com/abstract=7549379
- **Source code:** https://github.com/LDWLab/NEBULA (MIT licence)

## Viewers

| Viewer | Use it to |
|---|---|
| **Metabolome Records** | Read exact reactions with equations, generation transitions and EC numbers; select, filter and delete. |
| **Path Finder** | See every minimal Path to a compound, with branch points, shared steps and a full symbol key. |
| **Metabolic Map** | Place results on the KEGG global metabolism map, coloured by generation. |
| **Reaction Network** | Explore the hypergraph generation by generation: complexes, enzymes and stoichiometry. |
| **Protein Domain Viewer** | Go from an EC number to proteins, ECOD domains, active and binding sites, and 3D structures (experimental PDB complexes at `<= 5.0` Å when available, or AlphaFold DB predictions with pLDDT confidence as fallback). |

## Documentation

The user guide is in [`docs/guide/`](docs/guide/introduction.md) (Markdown with images) and is built into the application: press the **Help** button, then **Documentation**. Every viewer also has a **Key** button that explains each symbol it draws, and a guided tour and Quick Help are available from the Help menu. The application, documentation, and tour follow the active theme and share a **Display zoom** control (Aa − +) in the top-bar **Settings** menu and Help menu.

Technical notes for developers: [`docs/nebula_scientific_description.md`](docs/nebula_scientific_description.md), [`docs/and_or_graph_traversal.md`](docs/and_or_graph_traversal.md), [`docs/color-system-inventory.md`](docs/color-system-inventory.md).

## Running locally

Requirements: Python 3 (packages in `requirements.txt`) and Node.js with npm.

```bash
git clone https://github.com/LDWLab/NEBULA.git
cd NEBULA

# Backend (FastAPI, port 8020)
pip install -r requirements.txt
cd backend
python -m uvicorn app.main:app --port 8020

# Frontend (Vite dev server, port 5173; proxies /api to the backend)
cd ../frontend
npm install
npm run dev
```

`run.sh` and `run.ps1` start and stop both services. To serve the built interface from the backend, run `npm run build` in `frontend/` (it writes to `backend/static`).

## Docker / Docker Compose Deployment

A multi-stage `Dockerfile` and `docker-compose.yml` are included so NEBULA can be built and run locally in a single container (building the frontend into `backend/static` and serving both the API and SPA via FastAPI on port `8020`):

```bash
docker compose up --build
```

Once running, open:
- **Application:** `http://localhost:8020/NEBULA/` (also served at `http://localhost:8020/`)
- **Healthcheck:** `http://localhost:8020/api/health`

To restrict CORS origins or customize runtime settings, create a `.env` file (or export environment variables before running Compose):

```env
ALLOWED_ORIGINS=http://localhost:8020,https://nebula.chemistry.gatech.edu
```

By default, `docker-compose.yml` sets `ALLOWED_ORIGINS=${ALLOWED_ORIGINS:-*}` and single-threaded BLAS variables (`OPENBLAS_NUM_THREADS=1`, `OMP_NUM_THREADS=1`, `MKL_NUM_THREADS=1`), and monitors `http://127.0.0.1:8020/api/health` via the container healthcheck. To stop the container, run `docker compose down`.

## Maintaining the documentation

- Pages live in `docs/guide/*.md` and are listed in `docs/guide/manifest.json`. Images go in `docs/guide/images/`.
- Symbols are defined once in `frontend/src/components/Key/keyData.js` (meanings) and `Glyphs.jsx` (drawings). Pages show them with `<nebula-key view="path-finder"></nebula-key>` or `![](sym:pf-seed)`, and the in-app **Key** buttons use the same data.
- Citations use `[[9]](references#ref-9)`; the numbered list is `docs/guide/references.md`.
- `npm run check:docs` checks links, anchors, images, glyph ids, citations and legacy names. `npm run check:docs-contrast` checks text contrast in all six themes.
- Screenshots: start the backend and the dev server, then run `node scripts/capture-docs-screenshots.mjs` in `frontend/` (uses the installed Chrome or Edge through `playwright-core`; needs internet for the protein and KEGG scenes). Pass scene names to capture only some, for example `pf rn`.

## Data & Maintenance

Reactions, compounds, generations, the cofactor list, the EC-to-protein index, and ECOD domain assignments (**ECOD v295.2**, pulled monthly) are bundled in `backend/data` and loaded at start-up, so results are reproducible for a given release. KEGG reaction definitions and drawings, UniProt records and features, experimental PDB complexes (`<= 5.0` Å), and AlphaFold DB models with pLDDT confidence scores are fetched live on demand. The public server is hosted on-premises at the Georgia Institute of Technology and actively supported for at least five years. See [Data sources](docs/guide/reference-data-sources.md).

## Licence

MIT. See [LICENSE](LICENSE).
