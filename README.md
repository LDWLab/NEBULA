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

Technical notes for developers: [`docs/nebula_scientific_description.md`](docs/nebula_scientific_description.md) and [`docs/and_or_graph_traversal.md`](docs/and_or_graph_traversal.md).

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

Open `http://localhost:5173/NEBULA/` in your browser (or build the frontend with `npm run build` inside `frontend/` to write static assets to `backend/static` and serve directly from FastAPI at `http://localhost:8020/NEBULA/`).

Convenience launchers `run.sh` (macOS/Linux) and `run.ps1` (Windows) manage both services using a root virtual environment (`python3 -m venv venv`, then `./run.sh install && ./run.sh start` or `.\run.ps1 install; .\run.ps1 start`). See [`.env.example`](.env.example) for optional environment variables.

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

## Testing and documentation checks

- **Backend tests:** `python -m unittest backend/tests/test_ec_protein_mapping.py`
- **Frontend unit tests:** `node --test frontend/src/utils/keggLinks.test.js frontend/src/components/MolstarViewer/plddt.test.js frontend/src/components/ProteinViewer/exportProteinSvg.test.js`
- **Documentation & contrast checks:** run `npm run check:docs` and `npm run check:docs-contrast` inside `frontend/` (or with `npm --prefix frontend run ...`).
- **User guide maintenance:** Pages live in `docs/guide/*.md`, are listed in `docs/guide/manifest.json`, and use `.md` links (e.g., `[[9]](references.md#ref-9)`) so links work both in the in-app reader and on GitHub. Images go in `docs/guide/images/`, and reusable symbol definitions live in `frontend/src/components/Key/keyData.js` and `frontend/src/components/Key/Glyphs.jsx`.
- **Screenshots:** with the backend and Vite dev server running, run `node scripts/capture-docs-screenshots.mjs` inside `frontend/` (uses installed Chrome or Edge via `playwright-core`; pass scene prefixes such as `pf rn` to recapture a subset).

## Data & Maintenance

Reactions, compounds, generations, the cofactor list, the EC-to-protein index, and ECOD domain assignments (**ECOD v295.2**, pulled monthly) are bundled in `backend/data` and loaded at start-up, so results are reproducible for a given release. KEGG reaction definitions and drawings, UniProt records and features, experimental PDB complexes (`<= 5.0` Å), and AlphaFold DB models with pLDDT confidence scores are fetched live on demand. The public server is hosted on-premises at the Georgia Institute of Technology and actively supported for at least five years. See [Data sources](docs/guide/reference-data-sources.md).

## Licence

MIT. See [LICENSE](LICENSE).
