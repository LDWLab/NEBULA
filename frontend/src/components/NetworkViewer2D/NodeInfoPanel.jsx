import React, { useState } from 'react';
import {
  CircleDot,
  RectangleHorizontal,
  Ellipsis,
  X,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Search,
  Target,
  ArrowRight,
  Route,
  Dna,
} from 'lucide-react';
import compoundMapJson from '../SearchPanel/compound_map.json';
import ecMapJson from '../SearchPanel/ec_map.json';
import {
  getNodeKeggLinks,
  extractKeggReactionId,
  extractKeggEcId,
  extractKeggEcIds,
  formatKeggUrl,
} from '../../utils/keggLinks';

const extractSearchableCompoundId = (rawId) => {
  if (typeof rawId !== 'string') return null;
  const cleaned = rawId.trim().replace(/^cpd:/i, '').trim();
  if (!/^[CZ]\d{5}$/i.test(cleaned)) return null;
  return cleaned.toUpperCase();
};

/* ── Build lookup maps once at module load ── */
const compoundNameMap = new Map();
compoundMapJson.forEach(c => compoundNameMap.set(c.compound_id, c.name));

const ecInfoMap = new Map();
ecMapJson.forEach(e => ecInfoMap.set(e.ec_number, e));

const TYPE_CONFIG = {
  compound: { label: 'Compound', icon: CircleDot, accent: 'teal' },
  'reaction-in': { label: 'Reaction (in)', icon: RectangleHorizontal, accent: 'indigo' },
  'reaction-out': { label: 'Reaction (out)', icon: RectangleHorizontal, accent: 'indigo' },
  ec: { label: 'EC', icon: Ellipsis, accent: 'amber' },
};

const ACCENT_CLASSES = {
  teal: 'border',
  indigo: 'border',
  amber: 'border',
};

const BADGE_CLASSES = {
  teal: '',
  indigo: '',
  amber: '',
};

const Field = ({ label, value }) => {
  if (value === undefined || value === null || value === '') return null;
  return (
    <div className="flex items-start gap-1.5">
      <span className="text-[10px] font-semibold text-content-muted uppercase tracking-wider flex-shrink-0 mt-px w-16">{label}</span>
      <span className="text-[11px] text-content leading-tight break-words [overflow-wrap:anywhere]">{String(value)}</span>
    </div>
  );
};

const ReactionsList = ({ reactions }) => {
  const [expanded, setExpanded] = useState(false);
  if (!reactions || reactions.length === 0) return null;

  const shown = expanded ? reactions : reactions.slice(0, 3);
  const hasMore = reactions.length > 3;

  return (
    <div className="mt-1">
      <button
        onClick={() => setExpanded(prev => !prev)}
        className="flex items-center gap-1 text-[10px] font-semibold text-brand hover:text-brand-hover transition-colors"
      >
        {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        Reactions ({reactions.length})
      </button>
      {(expanded || reactions.length <= 3) && (
        <div className="mt-1 space-y-1 max-h-48 overflow-y-auto">
          {shown.map(r => {
            const keggRxnId = extractKeggReactionId(r.id);
            const keggRxnUrl = keggRxnId ? formatKeggUrl(keggRxnId) : null;
            const ecIds = extractKeggEcIds(r.ecList);

            return (
              <div key={r.id} className="rounded px-2 py-1 bg-surface-secondary/50 border border-brd/30">
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  {keggRxnUrl ? (
                    <a
                      href={keggRxnUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold font-mono text-link hover:underline"
                      title={`Open KEGG entry ${keggRxnId}`}
                    >
                      <span>{r.id}</span>
                      <ExternalLink className="w-3 h-3 flex-shrink-0" />
                    </a>
                  ) : (
                    <span className="inline-block text-[11px] font-semibold font-mono text-content">{r.id}</span>
                  )}
                </div>
                {ecIds.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-1">
                    {ecIds.map((ecId) => (
                      <a
                        key={ecId}
                        href={formatKeggUrl(ecId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-link hover:underline px-1.5 py-0.5 rounded bg-surface-overlay/70 border border-brd/40"
                        title={`Open KEGG entry ${ecId}`}
                      >
                        <span>EC {ecId}</span>
                        <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    ))}
                  </div>
                )}
                {r.equation && (
                  <div className="mt-0.5 text-[10px] text-content-secondary leading-tight break-words [overflow-wrap:anywhere]">{r.equation}</div>
                )}
              </div>
            );
          })}
          {hasMore && !expanded && (
            <span className="inline-block text-[10px] text-content-muted pl-1">+{reactions.length - 3} more...</span>
          )}
        </div>
      )}
    </div>
  );
};

const quickBtnClass =
  'inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-1 rounded-md text-[11px] font-medium border border-brd/60 bg-surface-overlay/85 text-content hover:border-brand hover:text-brand hover:bg-brand/5 transition-colors whitespace-normal break-words [overflow-wrap:anywhere] text-left';

const NodeCard = ({ node, degree, onRemove, reactions, onQuickSearch, onOpenProteinViewer }) => {
  const cfg = TYPE_CONFIG[node.type] || TYPE_CONFIG.compound;
  const accent = cfg.accent;
  const Icon = cfg.icon;

  // Resolve names from local maps
  const compoundName = node.type === 'compound' ? compoundNameMap.get(node.id) : undefined;
  const ecInfo = node.type === 'ec' ? ecInfoMap.get(node.ec || node.label) : undefined;
  const keggLinks = getNodeKeggLinks(node);

  const compoundSearchId = node.type === 'compound'
    ? [node.c_id, node.id].map(extractSearchableCompoundId).find(Boolean)
    : null;

  const isReactionNode = node.type === 'reaction-in' || node.type === 'reaction-out' || node.type === 'reaction';
  const reactionSearchId = isReactionNode
    ? [
        node.r_id,
        node.reaction?.reaction_id,
        node.reaction?.reactionId,
        node.reactionId,
        node.label,
        node.reaction?.reaction,
        node.id,
      ].map(extractKeggReactionId).find(Boolean)
    : null;

  const reactionEcIds = [];
  if (isReactionNode) {
    const seenEc = new Set();
    for (const ecField of [node.ec_id, node.reaction?.ec_list, node.ecList, node.ec_list]) {
      for (const ecId of extractKeggEcIds(ecField)) {
        if (!seenEc.has(ecId)) {
          seenEc.add(ecId);
          reactionEcIds.push(ecId);
        }
      }
    }
  }

  const ecSearchId = node.type === 'ec'
    ? [
        node.ec_id,
        node.ec,
        node.label,
        typeof node.id === 'string' ? node.id.replace(/^(?:ec_|EC_)/i, '') : null,
      ].map(extractKeggEcId).find(Boolean)
    : null;

  const quickActions = [];
  if (node.type === 'compound' && compoundSearchId && onQuickSearch) {
    quickActions.push(
      <button
        key="target"
        type="button"
        data-testid="quick-search-target"
        onClick={(e) => {
          e.stopPropagation();
          onQuickSearch({ mode: 'compound', target: compoundSearchId, source: '' });
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className={quickBtnClass}
        title={`Search pathways producing ${compoundSearchId}`}
      >
        <Target className="w-3.5 h-3.5 flex-shrink-0" />
        <span>Search as Target</span>
      </button>,
      <button
        key="source"
        type="button"
        data-testid="quick-search-source"
        onClick={(e) => {
          e.stopPropagation();
          onQuickSearch({ mode: 'compound', source: compoundSearchId, action: 'set-source' });
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className={quickBtnClass}
        title={`Use ${compoundSearchId} as pathway source`}
      >
        <ArrowRight className="w-3.5 h-3.5 flex-shrink-0" />
        <span>Set as Source</span>
      </button>,
      <button
        key="compounds"
        type="button"
        data-testid="quick-search-compounds"
        onClick={(e) => {
          e.stopPropagation();
          onQuickSearch({ mode: 'compounds', compounds: compoundSearchId });
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className={quickBtnClass}
        title={`Find all reactions involving ${compoundSearchId}`}
      >
        <Search className="w-3.5 h-3.5 flex-shrink-0" />
        <span>Find Reactions</span>
      </button>
    );
  } else if (isReactionNode && onQuickSearch) {
    if (reactionSearchId) {
      quickActions.push(
        <button
          key="rxn"
          type="button"
          data-testid="quick-search-reaction"
          onClick={(e) => {
            e.stopPropagation();
            onQuickSearch({ mode: 'reaction', reaction: reactionSearchId });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={quickBtnClass}
          title={`Trace pathways from reaction ${reactionSearchId}`}
        >
          <Route className="w-3.5 h-3.5 flex-shrink-0" />
          <span>Trace Reaction</span>
        </button>
      );
    }
    for (const ecId of reactionEcIds) {
      quickActions.push(
        <button
          key={`ec-${ecId}`}
          type="button"
          data-testid="quick-search-ec"
          onClick={(e) => {
            e.stopPropagation();
            onQuickSearch({ mode: 'ec', ec: ecId });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={quickBtnClass}
          title={`Find all reactions for EC ${ecId}`}
        >
          <Search className="w-3.5 h-3.5 flex-shrink-0" />
          <span>Search EC {ecId}</span>
        </button>
      );
    }
  } else if (node.type === 'ec' && ecSearchId) {
    if (onQuickSearch) {
      quickActions.push(
        <button
          key="ec-search"
          type="button"
          data-testid="quick-search-ec"
          onClick={(e) => {
            e.stopPropagation();
            onQuickSearch({ mode: 'ec', ec: ecSearchId });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={quickBtnClass}
          title={`Find all reactions for EC ${ecSearchId}`}
        >
          <Search className="w-3.5 h-3.5 flex-shrink-0" />
          <span>Search EC Reactions</span>
        </button>
      );
    }
    if (onOpenProteinViewer) {
      quickActions.push(
        <button
          key="protein-viewer"
          type="button"
          data-testid="quick-open-protein-viewer"
          onClick={(e) => {
            e.stopPropagation();
            onOpenProteinViewer(ecSearchId);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={quickBtnClass}
          title={`Open Protein Domain Viewer for EC ${ecSearchId}`}
        >
          <Dna className="w-3.5 h-3.5 flex-shrink-0" />
          <span>Open Protein Viewer</span>
        </button>
      );
    }
  }

  const exploreBlock = quickActions.length > 0 ? (
    <div className="pt-1.5 border-t border-brd/30 space-y-1">
      <div className="text-[10px] font-semibold text-content-muted uppercase tracking-wider">
        Explore in NEBULA
      </div>
      <div className="flex flex-wrap items-center gap-1 min-w-0">
        {quickActions}
      </div>
    </div>
  ) : null;

  const keggLinksBlock = keggLinks.length > 0 ? (
    <div className="flex items-start gap-1.5">
      <span className="text-[10px] font-semibold text-content-muted uppercase tracking-wider flex-shrink-0 mt-0.5 w-16">
        KEGG
      </span>
      <div className="flex flex-wrap items-center gap-1 min-w-0">
        {keggLinks.map((link) => (
          <a
            key={`${link.kind}-${link.id}`}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 text-[11px] font-mono font-medium text-link hover:underline px-1.5 py-0.5 rounded bg-surface-overlay/80 border border-brd/50"
            title={`Open KEGG entry ${link.id}`}
          >
            <span>{link.label}</span>
            <ExternalLink className="w-3 h-3 flex-shrink-0" />
          </a>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div className={`relative rounded-lg border border-brd/60 px-2.5 py-2 space-y-1.5 bg-surface-inset/30 ${ACCENT_CLASSES[accent]}`}
    style={{ borderColor: `rgb(var(--node-${accent === 'teal' ? 'compound' : accent === 'indigo' ? 'reaction' : 'ec'}-stroke) / 0.3)`, backgroundColor: `rgb(var(--node-${accent === 'teal' ? 'compound' : accent === 'indigo' ? 'reaction' : 'ec'}-fill) / 0.08)` }}>
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon className="w-3.5 h-3.5 flex-shrink-0 text-content-secondary" />
          <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-surface-inset text-content-secondary">
            {cfg.label}
          </span>
        </div>
        {onRemove && (
          <button onClick={onRemove} className="p-0.5 rounded hover:bg-surface-inset/60 text-content-muted hover:text-content transition-colors flex-shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Fields based on type */}
      {node.type === 'compound' && (
        <>
          <Field label="ID" value={node.id} />
          <Field label="Name" value={compoundName} />
          <Field label="Gen" value={node.generation} />
          <Field label="Rxns" value={degree} />
          {keggLinksBlock}
          {exploreBlock}
          <ReactionsList reactions={reactions} />
        </>
      )}

      {isReactionNode && (
        <>
          <Field label="ID" value={node.label || node.id} />
          {node.reaction && (
            <>
              <Field label="Equation" value={node.reaction.equation} />
              <Field label="Trans." value={node.reaction.transition} />
              <Field label="Coenz." value={node.reaction.coenzyme} />
              <Field label="Source" value={node.reaction.source} />
              {node.reaction.ec_list && node.reaction.ec_list.length > 0 && (
                <Field label="EC" value={node.reaction.ec_list.filter(e => e && e !== 'N/A').join(', ')} />
              )}
            </>
          )}
          <Field label="Degree" value={degree} />
          {keggLinksBlock}
          {exploreBlock}
        </>
      )}

      {node.type === 'ec' && (
        <>
          <Field label="EC" value={node.ec || node.label} />
          <Field label="Rxns" value={ecInfo?.reaction_count} />
          <Field label="Gen" value={node.generation} />
          <Field label="Degree" value={degree} />
          {keggLinksBlock}
          {exploreBlock}
        </>
      )}
    </div>
  );
};

const NodeInfoPanel = ({ selectedNodes, degreeMap, onDeselectNode, nodeReactionsMap, onQuickSearch, onOpenProteinViewer }) => {
  if (!selectedNodes || selectedNodes.length === 0) return null;

  return (
    <div
      data-testid="node-info-panel"
      className="absolute top-16 right-8 z-20 w-72 max-w-[calc(100%-3rem)] flex flex-col pointer-events-auto"
      style={{ maxHeight: 'calc(100% - 10rem)' }}
    >
      <div
        className="flex flex-col min-h-0 max-h-full bg-surface-overlay/92 backdrop-blur-xl rounded-xl border border-brd/50 shadow-xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex-shrink-0 px-3 py-2 border-b border-brd/40 flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-content-muted">
            Selection ({selectedNodes.length})
          </span>
        </div>

        {/* Scrollable card list */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
          {selectedNodes.map((node) => (
            <NodeCard
              key={node.id}
              node={node}
              degree={degreeMap.get(node.id) || 0}
              onRemove={onDeselectNode ? () => onDeselectNode(node.id) : undefined}
              reactions={nodeReactionsMap ? nodeReactionsMap.get(node.id) : undefined}
              onQuickSearch={onQuickSearch}
              onOpenProteinViewer={onOpenProteinViewer}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

export default NodeInfoPanel;
