import React, { useState, useEffect, useRef } from "react";
import { getApiUrl } from '../../config/api';
import { Card, CardContent } from "@/components/ui/card";
import { 
  Download, 
  X, 
  AlertCircle, 
  Info, 
  ChevronRight, 
  ExternalLink,
  Loader2,
} from "lucide-react";
import DomainVisualization from "../DomainVisualization";
import MolstarViewer, { getDomainColor } from "../MolstarViewer";
import { PLDDT_COLORS, formatAveragePlddt, getPlddtBand } from "../MolstarViewer/plddt";
import { generateProteinSVG, getDomainHierarchyLevels } from "./exportProteinSvg";
import { useMediaQuery } from 'react-responsive';
import KeyButton from '../Key/KeyButton';

// Download the referenced element as a high-resolution PNG using html2canvas.
// Dynamically imports the library so the initial bundle stays lean.
const downloadAsImage = async (ref, filename) => {
  try {
    if (!ref?.current) return;

    // Lazy-load to avoid adding html2canvas into the first paint bundle.
    const html2canvas = (await import("html2canvas")).default;

    const canvas = await html2canvas(ref.current, {
      scale: 2,           // increase resolution
      useCORS: true,      // allow cross-origin images where possible
      backgroundColor: null, // preserve transparent backgrounds
    });

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  } catch (err) {
    console.error("Failed to download image", err);
  }
};

const DomainBadge = ({ type }) => {
  const colors = {
    A: "bg-err-subtle text-err",
    X: "bg-info-subtle text-info",
    H: "bg-ok-subtle text-ok",
    T: "bg-brand/10 text-brand",
    F: "bg-warn-subtle text-warn",
    default: "bg-surface-inset text-content"
  };
  
  return (
    <span className={`inline-flex items-center justify-center w-5 h-5 rounded text-[10px] font-bold ${colors[type] || colors.default}`}>
      {type}
    </span>
  );
};

const DomainCell = ({ domain, proteinData, selectedRange, onSelectRange, domainPlddt = null }) => {
  if (!domain || !proteinData) return null;

  const ranges = (domain.ranges || []).filter(r => r && typeof r.start === 'number')
    .sort((a, b) => a.start - b.start);
  if (ranges.length === 0) return null;

  const bindingSites = ranges.reduce((count, range) => count + (proteinData.features?.filter(
    (feature) =>
      feature.location.start >= range.start &&
      feature.location.end <= range.end
  ).length || 0), 0);

  const levels = getDomainHierarchyLevels(domain);
  const plddtBand = getPlddtBand(domainPlddt);

  const domainColor = getDomainColor(domain.domain_id);
  const isRangeSelected = (range) => selectedRange?.start === range.start && selectedRange?.end === range.end;
  const isDomainSelected = ranges.some(isRangeSelected);

  // Clicking anywhere on the card selects the domain, keeping whichever range
  // segment was last chosen (or the first one if none is active yet).
  const handleCardClick = () => {
    if (!onSelectRange) return;
    onSelectRange(ranges.find(isRangeSelected) || ranges[0]);
  };

  return (
    <div
      id={`domain-cell-${domain.domain_id}`}
      role="button"
      tabIndex={0}
      onClick={handleCardClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleCardClick(); } }}
      className={`p-3 border rounded-lg transition-all duration-200 hover:shadow-md cursor-pointer
        ${isDomainSelected ? "ring-2 ring-inset ring-brand bg-brand/10 border-brand/40" : "border-brd/60 hover:bg-surface-inset/50 hover:border-brd"}`}
    >
      {/* Header row */}
      <div className="flex items-center justify-between mb-1.5 gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="w-3 h-3 rounded-sm flex-shrink-0" style={{ backgroundColor: domainColor }} />
          <span className="font-semibold text-sm text-content">{domain.domain_id}</span>
          {ranges.length > 1 && (
            <span className="text-[10px] text-content-muted bg-surface-inset/70 px-1.5 py-0.5 rounded-full flex-shrink-0" title="Disconnected segments">
              {ranges.length} segments
            </span>
          )}
        </div>
        <a
          href={`http://prodata.swmed.edu/ecod/af2_pdb/domain/${proteinData.primary_accession}_F1_${domain.domain_id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-info hover:text-info p-1 rounded-full hover:bg-info-subtle flex-shrink-0"
          title="View in ECOD"
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>

      {/* Range chips – disconnected segments of the same domain, kept together */}
      <div className="flex items-center gap-1 mb-2 flex-wrap">
        {ranges.map((range, i) => (
          <button
            key={`${domain.domain_id}-range-${i}`}
            type="button"
            onClick={(e) => { e.stopPropagation(); onSelectRange && onSelectRange(range); }}
            className={`px-1.5 py-0.5 rounded text-[11px] font-mono transition-colors
              ${isRangeSelected(range)
                ? "bg-brand text-white"
                : "bg-surface-inset/70 text-content-secondary hover:bg-surface-inset"}`}
            title={`Residues ${range.start}-${range.end}`}
          >
            {range.start}–{range.end}
          </button>
        ))}
      </div>

      {/* Tags row */}
      <div className="flex items-center gap-1.5 mb-2 flex-wrap">
        <span className="bg-brand/10 text-brand px-1.5 py-0.5 rounded text-[11px]">
          {bindingSites} {bindingSites === 1 ? "site" : "sites"}
        </span>
        {domain.family_id && (
          <span className="bg-warn-subtle text-warn px-1.5 py-0.5 rounded text-[11px] font-mono" title="ECOD Family ID">
            {domain.family_id}
          </span>
        )}
        {plddtBand && (
          <span
            data-testid={`domain-plddt-${domain.domain_id}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium border text-content"
            style={{
              backgroundColor: `${plddtBand.color}22`,
              borderColor: `${plddtBand.color}88`,
            }}
            title={`${plddtBand.label} — domain mean pLDDT`}
          >
            <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: plddtBand.color }} />
            <span>Avg pLDDT: {formatAveragePlddt(domainPlddt)}</span>
          </span>
        )}
      </div>

      {/* Compact hierarchy */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-1.5 gap-y-0.5 text-[11px]">
        {levels.map((lv) => (
          <React.Fragment key={lv.badge}>
            <DomainBadge type={lv.badge} />
            <div className="break-words text-content-secondary leading-5">{lv.label}</div>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

const DomainGrid = ({ 
  domains = [], 
  proteinData, 
  selectedDomain, 
  selectedRange, 
  onSelectDomain,
  domainAverages = {},
}) => {
  if (!domains || !Array.isArray(domains) || domains.length === 0) {
    return (
      <div className="text-center py-8 bg-surface-inset/70 rounded-lg border border-dashed border-brd/70">
        <Info className="w-5 h-5 mx-auto mb-2 text-content-muted" />
        <p className="text-content-secondary text-sm">No domain information available</p>
      </div>
    );
  }

  // One card per unique domain id (a domain may have several disconnected ranges)
  const sortedDomains = [...domains]
    .filter(d => d.ranges?.some(r => r && typeof r.start === 'number'))
    .sort((a, b) => {
      const aStart = Math.min(...a.ranges.map(r => r.start));
      const bStart = Math.min(...b.ranges.map(r => r.start));
      return aStart - bStart;
    });

  return (
    <div className="flex flex-col gap-2 p-1">
      {sortedDomains.map((domain, index) => (
        <DomainCell
          key={`domain-${domain.domain_id}-${index}`}
          domain={domain}
          proteinData={proteinData}
          selectedRange={selectedDomain?.domain_id === domain.domain_id ? selectedRange : null}
          onSelectRange={(range) => onSelectDomain(domain, range)}
          domainPlddt={domainAverages?.[domain.domain_id] ?? null}
        />
      ))}
    </div>
  );
};

const ProteinStats = ({ proteinData }) => {
  if (!proteinData) return null;
  
  const lengthVal = proteinData.sequence_length || proteinData.sequence?.length || (() => {
    const ends = (proteinData.domains || []).flatMap(d => d.ranges?.map(r => r.end) || []);
    return ends.length ? Math.max(...ends) : "N/A";
  })();

  const organismDisplay = proteinData.organism_code?.toUpperCase() || proteinData.organism_name || "N/A";

  const stats = [
    { label: "Accession", value: proteinData.primary_accession },
    { label: "Organism", value: organismDisplay, title: proteinData.organism_name || undefined },
    { label: "Length", value: lengthVal },
    { label: "Features", value: proteinData.features?.length || 0 },
    { label: "Domains", value: proteinData.domains?.length || 0 }
  ];
  
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {stats.map((stat, index) => (
        <div key={`stat-${index}`} className="flex items-center gap-1" title={stat.title}>
          <span className="text-content-muted">{stat.label}:</span>
          <span className="font-semibold text-content">{stat.value}</span>
        </div>
      ))}
    </div>
  );
};

const ProteinSelector = ({ data, selectedId, onChange }) => {
  const [isOpen, setIsOpen] = useState(false);
  
  if (!data || data.length === 0) return null;
  
  const selected = data.find(item => item.primary_accession === selectedId) || data[0];
  
  return (
    <div className="relative">
      <button
        className="border border-brd/80 rounded-lg py-1.5 px-3 text-xs bg-surface-inset/80 hover:bg-surface-inset 
                 focus:ring-2 focus:ring-brand/40 focus:border-brand outline-none
                 flex items-center justify-between gap-2 min-w-[220px] text-content"
        onClick={() => setIsOpen(!isOpen)}
      >
        <div className="flex flex-col items-start">
          <span className="font-semibold text-xs">{selected.uniprot_kb_id}</span>
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="font-mono text-[11px] text-content-secondary">{selected.primary_accession}</span>
            {selected.organism_code && (
              <span className="bg-ok-subtle text-ok text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase">
                {selected.organism_code}
              </span>
            )}
          </div>
        </div>
        <ChevronRight className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
      </button>
      
      {isOpen && (
        <div className="absolute z-50 mt-1 w-full bg-surface-overlay/95 border border-brd/70 rounded-lg shadow-lg max-h-60 overflow-auto backdrop-blur-sm">
          {data.map((item) => (
            <div
              key={item.primary_accession}
              className={`px-3 py-2 cursor-pointer hover:bg-surface-inset/60 
                        ${item.primary_accession === selectedId ? 'bg-brand/10' : ''} text-content`}
              onClick={() => {
                onChange(item.primary_accession);
                setIsOpen(false);
              }}
            >
              <div className="text-xs font-medium">{item.uniprot_kb_id}</div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="font-mono text-[11px] text-content-secondary">{item.primary_accession}</span>
                {item.organism_code && (
                  <span className="bg-ok-subtle text-ok text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase">
                    {item.organism_code}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const SkeletonBlock = ({ className = '' }) => (
  <div className={`bg-surface-inset/70 rounded-md animate-pulse ${className}`} />
);

// Mirrors the real layout (header / sequence bar / cards + 3D viewer) so the
// page doesn't jump when the actual data arrives.
const ProteinViewerSkeleton = () => (
  <div className="w-full h-full flex flex-col overflow-hidden">
    <div className="bg-surface-inset/60 px-4 py-3 border border-brd/50 rounded-t-lg flex-shrink-0">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
        <div className="space-y-2 min-w-0">
          <SkeletonBlock className="h-5 w-40" />
          <div className="flex gap-3">
            <SkeletonBlock className="h-3 w-20" />
            <SkeletonBlock className="h-3 w-24" />
            <SkeletonBlock className="h-3 w-16" />
          </div>
        </div>
        <SkeletonBlock className="h-8 w-60" />
      </div>
    </div>

    <div className="border-x border-brd/50 px-4 py-2 flex-shrink-0">
      <SkeletonBlock className="h-16 w-full" />
    </div>

    <div className="border border-brd/50 border-t-0 rounded-b-lg flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
      <div className="p-4 flex flex-col gap-2 w-full lg:w-[360px] lg:flex-shrink-0 border-b lg:border-b-0 lg:border-r border-brd/40">
        <SkeletonBlock className="h-4 w-32 mb-1" />
        {[...Array(4)].map((_, i) => (
          <SkeletonBlock key={i} className="h-28 w-full" />
        ))}
      </div>
      <div className="p-4 flex-1 min-w-0 flex flex-col">
        <SkeletonBlock className="h-4 w-24 mb-3" />
        <SkeletonBlock className="flex-1 w-full" />
      </div>
    </div>
  </div>
);

const ErrorCard = ({ message, ecNumber, isEmpty = false }) => (
  <Card className="w-full max-w-md">
    <CardContent className="p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        {isEmpty ? (
          <>
            <Info className="w-8 h-8 text-info" />
            <h3 className="text-lg font-medium text-content">No Annotated Proteins Found</h3>
            <p className="text-sm text-content-secondary">
              No UniProt protein sequences are currently linked to EC {ecNumber}. Some biochemically characterized EC activities are orphan enzymes without an annotated protein sequence.
            </p>
          </>
        ) : (
          <>
            <AlertCircle className="w-8 h-8 text-err" />
            <h3 className="text-lg font-medium text-err">Data Error</h3>
            <p className="text-content-secondary">{message || `No protein data available for EC number: ${ecNumber}`}</p>
          </>
        )}
      </div>
    </CardContent>
  </Card>
);

const ProteinViewer = ({ ecNumber, onClose }) => {
  const [data, setData] = useState(null);
  const [selectedId, setSelectedId] = useState("");
  const [proteinData, setProteinData] = useState(null);
  const [selectedDomain, setSelectedDomain] = useState(null);
  const [selectedRange, setSelectedRange] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState(null);
  const [scale, setScale] = useState(1);
  const [loadingProgress, setLoadingProgress] = useState({ loaded: 0, total: 0 });
  const [structureSource, setStructureSource] = useState('pdb');
  const [colorMode, setColorMode] = useState('domains');
  const [pdbEntries, setPdbEntries] = useState([]);
  const [selectedPdbId, setSelectedPdbId] = useState(null);
  const [pdbLoading, setPdbLoading] = useState(false);
  const [pdbResolvedAcc, setPdbResolvedAcc] = useState(null);
  const [pdbError, setPdbError] = useState(null);
  const [afdbAvailable, setAfdbAvailable] = useState(true); // optimistically true until checked
  const [plddtState, setPlddtState] = useState({ average: null, domainAverages: {}, loading: false, error: '' });
  const viewerRef = useRef(null);
  const containerRef = useRef(null);
  const molstarRef = useRef(null);
  const prevAccRef = useRef(null);
  const manualSourceSelectionRef = useRef({});
  const isSmallScreen = useMediaQuery({ maxWidth: 1024 });
  const abortRef = useRef(null);

  useEffect(() => {
    // Abort any in-flight background fetches when ecNumber changes or unmount
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const fetchData = async () => {
      try {
  setLoading(true);
        setError(null);
        setData(null);
        setSelectedId("");
        setLoadingProgress({ loaded: 0, total: 0 });
        prevAccRef.current = null;
        manualSourceSelectionRef.current = {};
        setPdbResolvedAcc(null);
        setPlddtState({ average: null, domainAverages: {}, loading: false, error: '' });

        // Step 1: Instantly get the accession list (no UniProt API calls)
        const accRes = await fetch(getApiUrl(`ec/${ecNumber}/accessions`), { signal: controller.signal });
        if (!accRes.ok) throw new Error("Failed to fetch accession list");
        const accData = await accRes.json();
        const accessions = accData.data || [];

        if (accessions.length === 0) {
          setData([]);
          setLoading(false);
          return;
        }

        setLoadingProgress({ loaded: 0, total: accessions.length });

        const fetchSingleAccession = async (accItem) => {
          const res = await fetch(
            getApiUrl(`accession/${accItem.accession}/domains?organism_code=${encodeURIComponent(accItem.organism_code || "")}`),
            { signal: controller.signal }
          );
          if (!res.ok) return null;
          const json = await res.json();
          return json?.data || null;
        };

        // Step 2: Find the first accession that loads cleanly (don't crash if accessions[0] is obsolete/missing)
        let firstIdx = -1;
        let firstEntry = null;
        let completedCount = 0;
        for (let i = 0; i < accessions.length; i++) {
          if (controller.signal.aborted) return;
          try {
            const entry = await fetchSingleAccession(accessions[i]);
            completedCount += 1;
            setLoadingProgress({ loaded: completedCount, total: accessions.length });
            if (entry) {
              firstIdx = i;
              firstEntry = entry;
              break;
            }
          } catch (itemErr) {
            if (itemErr.name === 'AbortError') return;
            completedCount += 1;
            setLoadingProgress({ loaded: completedCount, total: accessions.length });
          }
        }

        if (!firstEntry) {
          setData([]);
          setLoading(false);
          return;
        }

        // Maintain accession priority order as background fetches complete
        const entriesByIndex = new Map([[firstIdx, firstEntry]]);
        const publishOrdered = () => {
          const seenAcc = new Set();
          const ordered = [];
          Array.from(entriesByIndex.keys())
            .sort((a, b) => a - b)
            .forEach((idx) => {
              const item = entriesByIndex.get(idx);
              if (item && !seenAcc.has(item.primary_accession)) {
                seenAcc.add(item.primary_accession);
                ordered.push(item);
              }
            });
          setData(ordered);
        };

        publishOrdered();
        setSelectedId(firstEntry.primary_accession);
        setLoading(false);

        // Step 3: Fetch remaining accessions in the background with bounded concurrency
        const remainingIndices = [];
        for (let i = firstIdx + 1; i < accessions.length; i++) {
          remainingIndices.push(i);
        }
        let cursor = 0;
        const CONCURRENCY = 3;
        const worker = async () => {
          while (cursor < remainingIndices.length && !controller.signal.aborted) {
            const idx = remainingIndices[cursor++];
            try {
              const entry = await fetchSingleAccession(accessions[idx]);
              if (controller.signal.aborted) return;
              if (entry) {
                entriesByIndex.set(idx, entry);
                publishOrdered();
              }
            } catch (bgErr) {
              if (bgErr.name === 'AbortError') return;
            }
            completedCount += 1;
            setLoadingProgress({ loaded: completedCount, total: accessions.length });
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, remainingIndices.length) }, () => worker())
        );
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.error("Error loading data:", err);
        setError(err.message);
        setLoading(false);
      }
    };

    if (ecNumber) fetchData();

    return () => controller.abort();
  }, [ecNumber]);

  useEffect(() => {
    if (data && selectedId) {
      const selected = data.find((item) => item.primary_accession === selectedId);
      if (!selected) return;
      setProteinData(selected);

      // Only reset structure state when the accession actually changes,
      // not on every background-fetch data update.
      const acc = selected.primary_accession;
      if (prevAccRef.current !== acc) {
        prevAccRef.current = acc;
        const manualChoice = manualSourceSelectionRef.current[acc];
        setStructureSource(manualChoice || 'pdb');
        setColorMode('domains');
        setPdbEntries([]);
        setSelectedPdbId(null);
        setPdbLoading(true);
        setPdbResolvedAcc(null);
        setPdbError(null);
        setAfdbAvailable(true);

        // Reset domain selection on protein switch
        setSelectedDomain(null);
        setSelectedRange(null);
        if (selected.domains?.length) {
          const firstDomain = selected.domains[0];
          const firstRange = firstDomain.ranges?.[0] || null;
          setSelectedDomain(firstDomain);
          setSelectedRange(firstRange);
        }
      }
    }
  }, [data, selectedId]);

  // ── Fetch PDB entries + check AFDB availability when protein loads ──
  useEffect(() => {
    if (!proteinData?.primary_accession) return;
    const acc = proteinData.primary_accession;
    let cancelled = false;

    // Reset both states
    setPdbLoading(true);
    setPdbResolvedAcc(null);
    setPdbError(null);
    setPdbEntries([]);
    setSelectedPdbId(null);
    setAfdbAvailable(true); // optimistic until checked

    // Fetch PDB entries
    fetch(getApiUrl(`accession/${acc}/pdb`))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        if (cancelled) return;
        const entries = d.pdb_entries || [];
        setPdbEntries(entries);
        setSelectedPdbId(entries[0]?.pdb_id || null);
        const manualChoice = manualSourceSelectionRef.current[acc];
        if (!manualChoice) {
          setStructureSource(entries.length > 0 ? 'pdb' : 'afdb');
          setColorMode('domains');
        } else if (manualChoice === 'pdb' && entries.length === 0) {
          setStructureSource('afdb');
        }
        setPdbLoading(false);
        setPdbResolvedAcc(acc);
      })
      .catch((err) => {
        if (cancelled) return;
        setPdbEntries([]);
        setSelectedPdbId(null);
        setPdbError(err?.message || 'Failed to load PDB structures');
        const manualChoice = manualSourceSelectionRef.current[acc];
        if (!manualChoice || manualChoice === 'pdb') {
          setStructureSource('afdb');
        }
        setPdbLoading(false);
        setPdbResolvedAcc(acc);
      });

    // Check AFDB availability (same API MolstarViewer uses)
    fetch(`https://alphafold.ebi.ac.uk/api/prediction/${acc}`)
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (cancelled) return;
        setAfdbAvailable(!!data && data.length > 0);
      })
      .catch(() => {
        if (cancelled) return;
        setAfdbAvailable(false);
      });

    return () => { cancelled = true; };
  }, [proteinData?.primary_accession]);

  useEffect(() => {
    setPlddtState({ average: null, domainAverages: {}, loading: false, error: '' });
  }, [proteinData?.primary_accession, structureSource]);

  // Auto-scroll to the selected domain card when it changes
  useEffect(() => {
    if (selectedDomain) {
      const el = document.getElementById(`domain-cell-${selectedDomain.domain_id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    }
  }, [selectedDomain, selectedRange]);

  const handleSelectDomain = (domain, range) => {
    setSelectedDomain(domain);
    setSelectedRange(range);
    // Focus the 3D viewer on this domain
    if (molstarRef.current) {
      molstarRef.current.focusDomain(range);
    }
  };

  const handleExportSVG = async () => {
    if (!proteinData || exporting) return;
    setExporting(true);
    try {
      let snapshot = null;
      if (molstarRef.current?.captureSnapshot) {
        try {
          snapshot = await molstarRef.current.captureSnapshot();
        } catch (err) {
          console.warn('Failed to capture 3D structure snapshot for export:', err);
        }
      }
      const activePdbEntry = structureSource === 'pdb'
        ? pdbEntries.find((e) => e.pdb_id === (selectedPdbId || pdbEntries[0]?.pdb_id)) || null
        : null;
      const svg = generateProteinSVG(proteinData, ecNumber, {
        snapshot,
        structureSource,
        pdbEntry: activePdbEntry,
        colorMode,
        plddtState,
      });
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `protein-domains-${ecNumber}-${selectedId}.svg`;
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return <ProteinViewerSkeleton />;
  }

  if (error || !data || data.length === 0) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <ErrorCard message={error} ecNumber={ecNumber} isEmpty={!error} />
      </div>
    );
  }

  const isResolvingPdb = Boolean(proteinData?.primary_accession) && (pdbLoading || pdbResolvedAcc !== proteinData.primary_accession);

  return (
    <div className="w-full h-full mx-auto overflow-hidden flex flex-col" ref={viewerRef}>
      {/* ─── Row 1: Header ─── */}
      <div className="bg-surface-inset/60 px-4 py-2.5 border border-brd/50 rounded-t-lg flex-shrink-0">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
          {/* Left: EC info + stats */}
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-content">EC {ecNumber}</h2>
              <span className="bg-info-subtle text-info px-2 py-0.5 rounded text-xs font-medium">
                Protein View
              </span>
            </div>
            <ProteinStats proteinData={proteinData} />
          </div>
          
          {/* Right: Organism selector + action buttons */}
          <div className="flex items-center gap-2 flex-wrap flex-shrink-0">
            <ProteinSelector 
              data={data} 
              selectedId={selectedId} 
              onChange={setSelectedId}
            />
            {loadingProgress.total > 1 && loadingProgress.loaded < loadingProgress.total && (
              <span className="text-xs text-content-muted whitespace-nowrap animate-pulse">
                {loadingProgress.loaded}/{loadingProgress.total}
              </span>
            )}
            
            <div className="flex items-center gap-1">
              <KeyButton view="protein" variant="icon" className="!h-8 !w-8 rounded-full" />
              <button
                onClick={handleExportSVG}
                disabled={!proteinData || exporting}
                className="p-1.5 text-content-secondary hover:text-ok hover:bg-ok-subtle rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                title={exporting ? "Capturing 3D structure…" : "Export as SVG"}
              >
                {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              </button>

              <a
                href={`https://www.uniprot.org/uniprotkb/${proteinData?.primary_accession}/entry`}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 text-content-secondary hover:text-info hover:bg-info-subtle rounded-full transition-colors"
                title="Open in UniProt"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* ─── Sequence bar ─── */}
      {proteinData && (
        <div className="border-x border-brd/50 px-4 py-2 flex-shrink-0">
          <DomainVisualization
            proteinData={proteinData}
            selectedDomain={selectedDomain}
            setSelectedDomain={(d) => {
              setSelectedDomain(d);
              const range = d?.ranges?.[0];
              if (range) {
                setSelectedRange(range);
                if (molstarRef.current) molstarRef.current.focusDomain(range);
              }
            }}
            selectedRange={selectedRange}
            setSelectedRange={setSelectedRange}
            containerRef={containerRef}
            scale={scale}
            setScale={setScale}
            onDomainClick={handleSelectDomain}
          />
        </div>
      )}

      {/* ─── Body: domain cards + 3D viewer ─── */}
      {proteinData && (
        <div
          className={`border border-brd/50 border-t-0 rounded-b-lg flex-1 min-h-0 ${isSmallScreen ? 'flex flex-col overflow-y-auto' : 'flex flex-row'}`}
        >
          {/* Domain cards - scrollable, fixed width on desktop */}
          <div className={`p-3 flex flex-col overflow-hidden ${isSmallScreen ? 'border-b border-brd/40 flex-shrink-0' : 'border-r border-brd/40 min-h-0'}`}
               style={isSmallScreen ? { maxHeight: '45vh' } : { width: '360px', flexShrink: 0 }}>
            <div className="flex justify-between items-center mb-2 flex-shrink-0">
              <h3 className="font-semibold text-content text-sm">Domain Information</h3>
              <span className="text-xs text-content-secondary bg-surface-inset/60 px-2 py-0.5 rounded font-medium">
                {proteinData.domains?.length || 0} domains
              </span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
              <DomainGrid 
                domains={proteinData.domains}
                proteinData={proteinData}
                selectedDomain={selectedDomain}
                selectedRange={selectedRange}
                onSelectDomain={handleSelectDomain}
                domainAverages={!isResolvingPdb && structureSource === 'afdb' && afdbAvailable ? plddtState.domainAverages : {}}
              />
            </div>
          </div>

          {/* 3D viewer - takes all remaining width */}
          <div className={`p-3 flex flex-col flex-1 min-w-0 ${isSmallScreen ? 'min-h-[400px]' : 'min-h-0'}`}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 mb-2 flex-shrink-0">
              <h3 className="text-sm font-semibold text-content">3D Structure</h3>
              <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                {!isResolvingPdb && structureSource === 'afdb' && afdbAvailable && (
                  <label className="flex items-center gap-1.5 text-xs text-content-secondary">
                    Color by
                    <select
                      value={colorMode}
                      onChange={(e) => setColorMode(e.target.value)}
                      className="bg-surface border border-brd/50 rounded-md px-2 py-1 text-xs text-content focus:outline-none focus:ring-1 focus:ring-info/50"
                    >
                      <option value="domains">Domains and sites</option>
                      <option value="plddt">pLDDT confidence</option>
                    </select>
                  </label>
                )}
                {/* Structure source toggle */}
                <div className="flex items-center bg-surface rounded-md p-0.5 border border-brd/50">
                  <button
                    onClick={() => {
                      if (proteinData?.primary_accession) {
                        manualSourceSelectionRef.current[proteinData.primary_accession] = 'afdb';
                      }
                      setStructureSource('afdb');
                    }}
                    disabled={!afdbAvailable}
                    title={!afdbAvailable ? 'No resolved structure found' : 'AlphaFold predicted structure'}
                    className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                      structureSource === 'afdb'
                        ? afdbAvailable ? 'bg-info-subtle text-info' : 'bg-surface-inset text-content-muted'
                        : afdbAvailable ? 'text-content-muted hover:text-content' : 'text-content-muted/40 cursor-not-allowed'
                    }`}
                  >
                    AFDB
                  </button>
                  <button
                    onClick={() => {
                      if (proteinData?.primary_accession) {
                        manualSourceSelectionRef.current[proteinData.primary_accession] = 'pdb';
                      }
                      setStructureSource('pdb');
                      setColorMode('domains');
                    }}
                    disabled={pdbLoading || pdbEntries.length === 0}
                    title={pdbLoading ? 'Loading PDB entries…' : pdbEntries.length === 0 ? 'No resolved structure found' : 'Experimental structure from PDB'}
                    className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                      structureSource === 'pdb'
                        ? pdbEntries.length > 0 ? 'bg-info-subtle text-info' : 'bg-surface-inset text-content-muted'
                        : pdbEntries.length > 0 ? 'text-content-muted hover:text-content' : 'text-content-muted/40 cursor-not-allowed'
                    }`}
                  >
                    PDB
                  </button>
                </div>
                {/* PDB entry dropdown */}
                {!isResolvingPdb && structureSource === 'pdb' && pdbEntries.length > 0 && (
                  <select
                    value={selectedPdbId || pdbEntries[0].pdb_id}
                    onChange={(e) => setSelectedPdbId(e.target.value)}
                    className="bg-surface border border-brd/50 rounded-md px-2 py-0.5 text-xs text-content focus:outline-none focus:ring-1 focus:ring-info/50 max-w-[200px]"
                  >
                    {pdbEntries.map((entry) => (
                      <option key={entry.pdb_id} value={entry.pdb_id}>
                        {entry.pdb_id} · {entry.chain_count} chain{entry.chain_count > 1 ? 's' : ''} · {entry.resolution.toFixed(2)} Å
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {!isResolvingPdb && structureSource === 'afdb' && afdbAvailable && colorMode === 'plddt' && (
                <div
                  aria-label="pLDDT confidence legend"
                  className="w-full flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-content-secondary"
                >
                  {PLDDT_COLORS.map(({ color, label }) => (
                    <span key={color} className="inline-flex items-center gap-1.5">
                      <span className="w-3 h-3 rounded-sm flex-shrink-0" style={{ backgroundColor: color }} />
                      {label}
                    </span>
                  ))}
                  <span
                    data-testid="plddt-average"
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface-inset/70 border border-brd/50 text-xs text-content"
                  >
                    <span className="font-medium text-content-secondary">Avg pLDDT:</span>
                    <span className="font-semibold tabular-nums text-content">
                      {plddtState.loading ? 'Loading…' : formatAveragePlddt(plddtState.average)}
                    </span>
                  </span>
                </div>
              )}
            </div>
            <div className="flex-1 min-h-0">
              {(() => {
                // Resolve the active structure URL up front
                const activePdbEntry = structureSource === 'pdb'
                  ? pdbEntries.find((e) => e.pdb_id === (selectedPdbId || pdbEntries[0]?.pdb_id)) || null
                  : null;
                const pdbUrl = activePdbEntry?.bcif_url || activePdbEntry?.structure_url || null;
                const pdbFallbackUrl = structureSource === 'pdb' && activePdbEntry?.structure_url && activePdbEntry.structure_url !== pdbUrl
                  ? activePdbEntry.structure_url
                  : null;

                if (isResolvingPdb) {
                  return (
                    <div className="w-full h-full flex items-center justify-center rounded-lg border border-brd/40 bg-surface-inset/40">
                      <span className="text-sm text-content-muted animate-pulse">Checking available 3D structures…</span>
                    </div>
                  );
                }
                if (structureSource === 'pdb' && pdbEntries.length === 0) {
                  return (
                    <div className="w-full h-full flex flex-col items-center justify-center rounded-lg border border-brd/40 bg-surface-inset/40">
                      <span className="text-sm text-content-secondary">No PDB structure available</span>
                      <span className="text-xs text-content-muted mt-1">for accession {proteinData.primary_accession}</span>
                    </div>
                  );
                }
                if (structureSource === 'pdb' && pdbUrl === null) {
                  // PDB selected but URL resolution failed
                  return (
                    <div className="w-full h-full flex flex-col items-center justify-center rounded-lg border border-brd/40 bg-surface-inset/40">
                      <span className="text-sm text-content-secondary">PDB structure URL not available</span>
                    </div>
                  );
                }
                if (structureSource === 'afdb' && !afdbAvailable) {
                  return (
                    <div className="w-full h-full flex flex-col items-center justify-center rounded-lg border border-brd/40 bg-surface-inset/40">
                      <span className="text-sm text-content-secondary">No AlphaFold structure available</span>
                      <span className="text-xs text-content-muted mt-1">for accession {proteinData.primary_accession}</span>
                    </div>
                  );
                }

                return (
                  <MolstarViewer
                    key={structureSource === 'pdb' ? `pdb-${activePdbEntry.pdb_id}` : `afdb-${proteinData.primary_accession}`}
                    ref={molstarRef}
                    accession={proteinData.primary_accession}
                    externalUrl={structureSource === 'pdb' ? pdbUrl : null}
                    fallbackUrl={pdbFallbackUrl}
                    domains={proteinData.domains}
                    features={proteinData.features}
                    colorMode={colorMode}
                    onConfidenceChange={setPlddtState}
                  />
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ProteinViewer;
