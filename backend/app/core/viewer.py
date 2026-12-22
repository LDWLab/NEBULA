from fastapi import HTTPException, BackgroundTasks
from fastapi.responses import FileResponse
import asyncio
import pandas as pd
import numpy as np
from typing import Dict, Optional, List
import json
import re
import tempfile
import os
import threading
from pathlib import Path

from app.utils.helpers import create_backtrack_df, parse_ec_list, add_compound_generation
from app.core.uniprot import (
    EcodIndex,
    EcProteinIndex,
    EC_TOKEN_RE,
    fetch_uniprot_by_accession,
    filter_important_features,
    get_single_uniprot_entry,
    get_uniprot_entries_from_mapper,
    integrate_ecod_data,
    list_accessions_for_ec,
)
from app.core.hypergraph import HyperGraph, find_pathways, collect_flat_reactions


def get_uniprot_from_ec(ec_number: str, domains_df: pd.DataFrame) -> List[Dict]:
    """Get domain information from domains.csv using exact EC token matching
    (not regex substring matching) in deterministic order.
    """
    try:
        ec_number = ec_number.strip()
        if not ec_number or domains_df is None or domains_df.empty:
            return []

        def _has_exact_ec(ec_val) -> bool:
            if pd.isna(ec_val):
                return False
            tokens = [t.strip() for t in EC_TOKEN_RE.split(str(ec_val)) if t.strip()]
            return ec_number in tokens

        mask = domains_df['ec'].apply(_has_exact_ec)
        cols = [c for c in ['accession', 'organism_name', 'domain_id', 'A', 'X', 'H', 'T', 'F', 'range', 'length'] if c in domains_df.columns]
        result_df = domains_df.loc[mask, cols].drop_duplicates().copy()
        sort_cols = [c for c in ['organism_name', 'accession', 'domain_id'] if c in result_df.columns]
        if sort_cols:
            result_df = result_df.sort_values(sort_cols, kind='mergesort')
        result_df = result_df.where(pd.notna(result_df), None)
        return result_df.to_dict('records')
    except Exception as e:
        print(f"Error reading domains data: {e}")
        return []


class MetabolicViewer:
    def __init__(self):
        """Initialize the MetabolicViewer with required data files"""
        BASE_DIR = Path(__file__).parent.parent.parent
        DATA_DIR = BASE_DIR / "data"
        
        # data file
        self.df = pd.read_csv(DATA_DIR / "simulations.csv")
        self.generation_df = pd.read_csv(DATA_DIR / "generations.csv")
        self.domain_df = pd.read_csv(DATA_DIR / "domains.csv")
        self.cof_df = pd.read_csv(DATA_DIR / "cofactors.csv")
        self.cofactors = self.cof_df.loc[:, 'Compound ID'].tolist()
        
        with open(DATA_DIR / "gene_mapper.json", "r", encoding="utf-8") as f:
            self.gene_mapper = json.load(f)

        # Build O(1) startup indexes (streams ecod_domains.csv directly instead of retaining a 734k-row DataFrame)
        self.ecod_index = EcodIndex(
            ecod_csv_path=DATA_DIR / "ecod_domains.csv",
            domain_df=self.domain_df,
            hierarchy_path=DATA_DIR / "ecod_hierarchy.json",
        )
        self.ec_index = EcProteinIndex(
            gene_mapper=self.gene_mapper,
            domain_df=self.domain_df,
            ecod_accessions=self.ecod_index.accessions,
        )
        
        # processing the data
        self.generation_df.set_index("compound_id", inplace=True)
        self.gen_mapper = self.generation_df["modified_generation"].dropna().to_dict()
        self.current_df: Optional[pd.DataFrame] = None
        self.current_target: Optional[str] = None
        self._export_lock = threading.Lock()

        # Build hypergraph index for AND-OR backward reachability
        self.hypergraph = HyperGraph.from_dataframe(self.df)

    async def get_ec_data(self, ec_number: str) -> Dict:
        """Get local domain records for an exact EC number from domains.csv"""
        try:
            uniprot_data = self.ec_index.get_domain_rows(ec_number)
            return {"data": uniprot_data, "total": len(uniprot_data)}
        except Exception as e:
            return {"error": str(e)}
        
    async def get_ec_uniprot_data(self, ec_number: str) -> Dict:
        """Get UniProt data for an EC number"""
        try:
            entries = await asyncio.to_thread(
                get_uniprot_entries_from_mapper,
                ec_number,
                self.gene_mapper,
                self.ec_index,
                self.ecod_index.accessions,
            )
            entries = [filter_important_features(entry) for entry in entries]
            return {"data": entries}
        except Exception as e:
            return {"error": str(e)}
        
    async def get_ec_domains(self, ec_number: str) -> Dict:
        """Get integrated domain data for an EC number"""
        try:
            entries = await asyncio.to_thread(
                get_uniprot_entries_from_mapper,
                ec_number,
                self.gene_mapper,
                self.ec_index,
                self.ecod_index.accessions,
            )
            entries = [filter_important_features(entry) for entry in entries]
            entries = integrate_ecod_data(entries, ecod_index=self.ecod_index)
            return {"data": entries}
        except Exception as e:
            return {"error": str(e)}

    def list_ec_accessions(self, ec_number: str) -> Dict:
        """List candidate accessions for an EC number (O(1) local lookup with cached UniProt fallback)"""
        try:
            accessions = list_accessions_for_ec(
                ec_number,
                self.gene_mapper,
                ec_index=self.ec_index,
                ecod_accessions=self.ecod_index.accessions,
            )
            return {"data": accessions}
        except Exception as e:
            return {"error": str(e)}

    async def get_single_accession_domains(self, accession: str, organism_code: str = "") -> Dict:
        """Fetch domain data for a single accession (off the event loop, using shared UniProt cache)"""
        try:
            entry = await asyncio.to_thread(
                get_single_uniprot_entry,
                accession,
                organism_code,
            )
            if entry is None:
                return {"error": f"Could not fetch entry for {accession}"}
            entry = filter_important_features(entry)
            entries = integrate_ecod_data([entry], ecod_index=self.ecod_index)
            return {"data": entries[0] if entries else None}
        except Exception as e:
            return {"error": str(e)}

    async def get_pdb_structures(self, accession: str) -> Dict:
        """Get experimental PDB structures for a UniProt accession.

        Uses UniProt's own PDB cross-references (reusing the cached UniProt entry
        fetched for domains). Filters out entries with resolution > 5 A or no
        numeric resolution (e.g. NMR), keeps one representative (finest resolution)
        per chain count, and sorts by largest chain count first, then finest
        resolution and PDB ID.
        """
        entry = await asyncio.to_thread(fetch_uniprot_by_accession, accession)
        if entry is None:
            return {"error": f"Could not fetch UniProt entry for {accession}"}

        pdb_xrefs = []
        for xref in entry.get("uniProtKBCrossReferences", []):
            if xref.get("database") == "PDB":
                props = {p["key"]: p.get("value", "") for p in xref.get("properties", [])}
                pdb_xrefs.append((xref.get("id", ""), props))

        # Parse resolution and chain count; discard >5 A or non-numeric resolution
        candidates = []
        for pdb_id, props in pdb_xrefs:
            res_str = props.get("Resolution", "-")
            chains_str = props.get("Chains", "")
            try:
                resolution = float(res_str.replace("A", "").replace("Å", "").strip())
            except ValueError:
                continue
            if resolution > 5.0:
                continue
            chain_letters = chains_str.split("=", 1)[0].split("/")
            chain_count = sum(1 for c in chain_letters if c.strip())
            if chain_count == 0:
                chain_count = 1
            candidates.append({
                "pdb_id": pdb_id,
                "resolution": resolution,
                "chain_count": chain_count,
                "chains": chains_str,
                "method": props.get("Method", "-"),
            })

        # Keep finest resolution per chain count
        best_per_chain = {}
        for c in candidates:
            existing = best_per_chain.get(c["chain_count"])
            if existing is None or (c["resolution"], c["pdb_id"].upper()) < (existing["resolution"], existing["pdb_id"].upper()):
                best_per_chain[c["chain_count"]] = c

        pdb_entries = sorted(
            best_per_chain.values(),
            key=lambda e: (-e["chain_count"], e["resolution"], e["pdb_id"].upper()),
        )
        pdb_entries = [
            {
                "pdb_id": e["pdb_id"].upper(),
                "resolution": e["resolution"],
                "chain_count": e["chain_count"],
                "chains": e["chains"],
                "method": e["method"],
                "structure_url": f"https://files.rcsb.org/download/{e['pdb_id'].upper()}.cif",
                "bcif_url": f"https://www.ebi.ac.uk/pdbe/entry-files/download/{e['pdb_id'].lower()}.bcif",
            }
            for e in pdb_entries
        ]
        return {"pdb_entries": pdb_entries, "total": len(pdb_entries)}

    async def get_backtrace(self, target: str, source: str=None, skip_cofactor=True) -> Dict:
        """
        Perform backtrace analysis for a target compound
        Returns reaction pathway data including EC numbers
        """
        try:
            with self._export_lock:
                self.current_target = target
            
            if skip_cofactor:
                cofactors = self.cofactors
            else:
                cofactors = []
            
            backtrack_df = create_backtrack_df(self.df, target, self.gen_mapper, cofactors, source)
            
            if backtrack_df.empty:
                return {"data": []}
            
            # Replace NaN/inf values before creating transition
            backtrack_df = backtrack_df.replace([np.inf, -np.inf], None)
            backtrack_df = backtrack_df.fillna('N/A')
            
            # Parse EC list into proper list format
            backtrack_df['ec_list'] = backtrack_df['ec_list'].apply(parse_ec_list)
            
            # Create display DataFrame with all required columns
            display_df = pd.DataFrame({
                'reaction': backtrack_df['reaction'],
                'source': backtrack_df['source'],
                'coenzyme': backtrack_df['coenzyme'],
                'equation': backtrack_df['equation'],
                'transition': backtrack_df.apply(
                    lambda row: f"{int(row.get('reactant_gen'))} -> {int(row.get('product_gen'))}", 
                    axis=1
                ),
                'target': backtrack_df['target'],
                'ec_list': backtrack_df['ec_list'],
            })
            
            with self._export_lock:
                self.current_df = display_df.copy()
            
            # drop duplicate reaction entry
            display_df.drop_duplicates(["equation"], inplace=True)
            
            # aggrigate data
            agg_df = {col: 'first' for col in display_df.columns if col != "reaction"}
            agg_df['target'] = lambda x: ', '.join(x)
            display_df = display_df.groupby("reaction").agg(agg_df).reset_index()
            display_df = display_df.sort_values(['transition'])
            # add product generation
            display_df.loc[:, "compound_generation"] = display_df.equation.apply(lambda x: add_compound_generation(x, self.gen_mapper))
            display_df.loc[:, "max_generation"] = display_df["compound_generation"].apply(lambda x: max(x.values()))
            display_df = display_df.sort_values("max_generation") 
            
            return {"data": display_df.to_dict('records')}
        except Exception as e:
            return {"data": [], "error": str(e)}

    async def get_reaction_backtrace(self, reaction_id: str, skip_cofactor=True) -> Dict:
        """
        Given a reaction ID, show that reaction and backtrace its source
        (reactant) compounds to find their upstream origins.
        Returns the reaction itself plus all upstream backtrace results.
        """
        try:
            import re as _re
            # Match rows where reaction_id column equals the given ID
            reaction_rows = self.df[self.df['reaction_id'] == reaction_id]
            if reaction_rows.empty:
                return {"data": []}

            if skip_cofactor:
                cofactors = set(self.cofactors)
            else:
                cofactors = set()

            # ── Build result rows for the reaction itself ──
            rx_df = reaction_rows.copy()
            rx_df = rx_df.replace([np.inf, -np.inf], None).fillna('N/A')
            rx_df['ec_list'] = rx_df['ec_list'].apply(parse_ec_list)

            display_df = pd.DataFrame({
                'reaction': rx_df['reaction'],
                'source': rx_df['source'],
                'coenzyme': rx_df['coenzyme'],
                'equation': rx_df['equation'],
                'transition': rx_df.apply(
                    lambda row: f"{int(row['reactant_gen']) if row['reactant_gen'] not in (None, 'N/A') else 0} -> {int(row['product_gen']) if row['product_gen'] not in (None, 'N/A') else 0}",
                    axis=1
                ),
                'target': rx_df['products'],
                'ec_list': rx_df['ec_list'],
            })
            display_df.drop_duplicates(["equation"], inplace=True)
            agg_df = {col: 'first' for col in display_df.columns if col != "reaction"}
            agg_df['target'] = lambda x: ', '.join(x)
            display_df = display_df.groupby("reaction").agg(agg_df).reset_index()
            display_df = display_df.sort_values(['transition'])
            display_df.loc[:, "compound_generation"] = display_df.equation.apply(
                lambda x: add_compound_generation(x, self.gen_mapper)
            )
            display_df.loc[:, "max_generation"] = display_df["compound_generation"].apply(
                lambda x: max(x.values()) if x else 0
            )
            display_df = display_df.sort_values("max_generation")
            reaction_self_rows = display_df.to_dict('records')

            # ── Collect reactant compounds and backtrace them ──
            reactant_compounds = set()
            for _, row in reaction_rows.iterrows():
                reactants_str = str(row.get('reactants', ''))
                reactant_compounds.update(_re.findall(r'[CZ]\d{5}', reactants_str))

            compounds_to_trace = reactant_compounds - cofactors

            all_results = list(reaction_self_rows)
            seen = {row.get('reaction', '') for row in all_results}

            for compound in compounds_to_trace:
                result = await self.get_backtrace(compound, skip_cofactor=skip_cofactor)
                if result.get('data'):
                    for row in result['data']:
                        key = row.get('reaction', '')
                        if key not in seen:
                            seen.add(key)
                            all_results.append(row)

            return {"data": all_results}
        except Exception as e:
            return {"data": [], "error": str(e)}

    async def get_ec_reactions(self, ec_number: str) -> Dict:
        """
        Given an EC number, find all reactions that reference it and return
        them in the same format as compound backtrace results.
        """
        try:
            import re as _re
            # Filter rows where ec_list contains the exact EC number
            escaped = _re.escape(ec_number)
            pattern = rf'(?:^|[,\s]){escaped}(?:[,\s]|$)'
            ec_rows = self.df[self.df['ec_list'].str.contains(pattern, na=False, regex=True)].copy()
            if ec_rows.empty:
                return {"data": []}

            # Replace NaN/inf
            ec_rows = ec_rows.replace([np.inf, -np.inf], None)
            ec_rows = ec_rows.fillna('N/A')

            # Parse EC list
            ec_rows['ec_list'] = ec_rows['ec_list'].apply(parse_ec_list)

            # Build display DataFrame in the same format as backtrace
            display_df = pd.DataFrame({
                'reaction': ec_rows['reaction'],
                'source': ec_rows['source'],
                'coenzyme': ec_rows['coenzyme'],
                'equation': ec_rows['equation'],
                'transition': ec_rows.apply(
                    lambda row: f"{int(row.get('reactant_gen', 0)) if row.get('reactant_gen') not in (None, 'N/A') else 0} -> {int(row.get('product_gen', 0)) if row.get('product_gen') not in (None, 'N/A') else 0}",
                    axis=1
                ),
                'target': ec_rows.get('products', 'N/A'),
                'ec_list': ec_rows['ec_list'],
            })

            # Deduplicate by equation
            display_df.drop_duplicates(["equation"], inplace=True)

            # Aggregate by reaction
            agg_df = {col: 'first' for col in display_df.columns if col != "reaction"}
            agg_df['target'] = lambda x: ', '.join(x)
            display_df = display_df.groupby("reaction").agg(agg_df).reset_index()
            display_df = display_df.sort_values(['transition'])

            # Add compound generation info
            display_df.loc[:, "compound_generation"] = display_df.equation.apply(
                lambda x: add_compound_generation(x, self.gen_mapper)
            )
            display_df.loc[:, "max_generation"] = display_df["compound_generation"].apply(
                lambda x: max(x.values()) if x else 0
            )
            display_df = display_df.sort_values("max_generation")

            return {"data": display_df.to_dict('records')}
        except Exception as e:
            return {"data": [], "error": str(e)}

    async def get_compound_set_reactions(self, compounds: List[str], match_mode: str = "any") -> Dict:
        """
        Given a set of compound IDs, find all reactions where those compounds
        appear as a reactant or a product.

        Args:
            compounds: List of KEGG compound IDs to search for.
            match_mode: 'any' (union — reaction contains at least one of the
                        compounds) or 'all' (intersection — reaction contains
                        every compound in the set, on either side).
        """
        try:
            import re as _re

            if not compounds:
                return {"data": []}

            combined = (self.df['reactants'].fillna('') + ' ' + self.df['products'].fillna(''))

            patterns = [
                _re.compile(r'(?:^|\+|\s)' + _re.escape(c) + r'(?:$|\+|\s)')
                for c in compounds
            ]
            match_masks = [combined.str.contains(p, regex=True, na=False) for p in patterns]

            if match_mode == "all":
                mask = match_masks[0]
                for m in match_masks[1:]:
                    mask = mask & m
            else:
                mask = match_masks[0]
                for m in match_masks[1:]:
                    mask = mask | m

            cpd_rows = self.df[mask].copy()
            if cpd_rows.empty:
                return {"data": []}

            cpd_rows = cpd_rows.replace([np.inf, -np.inf], None)
            cpd_rows = cpd_rows.fillna('N/A')

            cpd_rows['ec_list'] = cpd_rows['ec_list'].apply(parse_ec_list)

            display_df = pd.DataFrame({
                'reaction': cpd_rows['reaction'],
                'source': cpd_rows['source'],
                'coenzyme': cpd_rows['coenzyme'],
                'equation': cpd_rows['equation'],
                'transition': cpd_rows.apply(
                    lambda row: f"{int(row['reactant_gen']) if row['reactant_gen'] not in (None, 'N/A') else 0} -> {int(row['product_gen']) if row['product_gen'] not in (None, 'N/A') else 0}",
                    axis=1
                ),
                'target': cpd_rows['products'],
                'ec_list': cpd_rows['ec_list'],
            })

            display_df.drop_duplicates(["equation"], inplace=True)

            agg_df = {col: 'first' for col in display_df.columns if col != "reaction"}
            agg_df['target'] = lambda x: ', '.join(x)
            display_df = display_df.groupby("reaction").agg(agg_df).reset_index()
            display_df = display_df.sort_values(['transition'])

            display_df.loc[:, "compound_generation"] = display_df.equation.apply(
                lambda x: add_compound_generation(x, self.gen_mapper)
            )
            display_df.loc[:, "max_generation"] = display_df["compound_generation"].apply(
                lambda x: max(x.values()) if x else 0
            )
            display_df = display_df.sort_values("max_generation")

            return {"data": display_df.to_dict('records')}
        except Exception as e:
            return {"data": [], "error": str(e)}

    async def get_backtrace_tree(
        self,
        target: str,
        sources: List[str] = None,
        skip_cofactor: bool = True,
        mode: str = "parallel",
        max_paths: int = 6000,
    ) -> Dict:
        """
        Pathway search from the seed compounds (and optional sources) to
        ``target``: forward network expansion → backward pruning → minimal
        cycle-free hyperpath enumeration (see ``hypergraph.find_pathways``).

        Args:
            target: Target compound ID.
            sources: Optional source compound IDs. When given, they are
                     added to the starting compounds and every returned
                     path must consume at least one of them.
            skip_cofactor: Whether cofactors are treated as always available.
            mode: "parallel" (default) — all routes whose substrates appear no
                  later than their products, including parallel / lateral
                  same-generation reactions;
                  "earliest" — only strictly generation-increasing routes.
            max_paths: Cap on the number of enumerated paths.
        """
        try:
            cofactors = set(self.cofactors) if skip_cofactor else set()
            source_set = set(sources) if sources else set()
            rule = "strict" if mode == "earliest" else "monotone"

            result = find_pathways(
                self.hypergraph,
                target,
                self.gen_mapper,
                cofactors,
                source_set,
                max_solutions=max_paths,
                rule=rule,
                max_expansions=3_000_000,
                time_limit=12.0 if max_paths <= 2000 else (30.0 if max_paths <= 6000 else 45.0),
            )
            result["stats"]["mode"] = mode

            # Flat reaction list (powers table / 2D / 3D views)
            flat_rows = collect_flat_reactions(
                self.hypergraph, target, self.gen_mapper, cofactors
            )
            # Every reaction of every listed path must also exist in the
            # other viewers, otherwise focusing a path there shows gaps.
            present = {row["reaction"] for row in flat_rows}
            for rxn in result["graph"]["reactions"]:
                if rxn["reaction"] in present:
                    continue
                present.add(rxn["reaction"])
                edge = self.hypergraph.edges[rxn["id"]]
                flat_rows.append({
                    "reaction": edge.reaction,
                    "source": edge.source or "",
                    "coenzyme": edge.coenzyme or "",
                    "equation": edge.equation or "",
                    "transition": f"{int(edge.reactant_gen)} -> {int(edge.product_gen)}",
                    "target": ", ".join(rxn["products"]) or target,
                    "ec_list": edge.ec_list or [],
                    "reactant_gen": edge.reactant_gen,
                    "product_gen": edge.product_gen,
                })
            # Add compound_generation + max_generation (table view needs these)
            for row in flat_rows:
                cpd_gen = add_compound_generation(row["equation"], self.gen_mapper)
                row["compound_generation"] = cpd_gen
                row["max_generation"] = max(cpd_gen.values()) if cpd_gen else 0

            return {
                "target": target,
                "sources": sources or [],
                "graph": result["graph"],
                "stats": result["stats"],
                "solutions": result["solutions"],
                "clusters": result.get("clusters", []),
                "data": flat_rows,
            }
        except Exception as e:
            return {"target": target, "sources": sources or [], "graph": None, "stats": {}, "solutions": [], "clusters": [], "data": [], "error": str(e)}

    async def download_csv(self, background_tasks: BackgroundTasks) -> FileResponse:
        """Generate and return a CSV file of the current dataframe"""
        with self._export_lock:
            df_snapshot = self.current_df.copy() if self.current_df is not None else None
            target_snapshot = self.current_target

        if df_snapshot is None:
            raise HTTPException(status_code=400, detail="No data available for download")
        
        try:
            with tempfile.NamedTemporaryFile(mode='w', delete=False, suffix='.csv') as tmp_file:
                df_snapshot.to_csv(tmp_file.name, index=False)
                tmp_file_path = tmp_file.name

            filename = f"metabolic_pathway_{target_snapshot or 'data'}.csv"
            
            # Schedule cleanup task
            background_tasks.add_task(os.unlink, tmp_file_path)
            
            return FileResponse(
                path=tmp_file_path,
                filename=filename,
                media_type='text/csv'
            )
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error generating CSV file: {str(e)}")