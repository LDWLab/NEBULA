import os
from pathlib import Path

# Prevent OpenBLAS / MKL / OpenMP from reserving 32-64 MB per logical CPU core
# (e.g. ~1 GB on 20-core Windows machines) when numpy/pandas is imported.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

# Define base directories
BASE_DIR = Path(__file__).parent.parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
TEMPLATES_DIR = BASE_DIR / "templates"
DOCS_DIR = BASE_DIR.parent / "docs" / "guide"