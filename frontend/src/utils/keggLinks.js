export const KEGG_ENTRY_BASE_URL = 'https://www.kegg.jp/entry/';

export function formatKeggUrl(id) {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  return `${KEGG_ENTRY_BASE_URL}${encodeURIComponent(trimmed)}`;
}

export function extractKeggCompoundId(rawId) {
  if (typeof rawId !== 'string') return null;
  const cleaned = rawId.trim().replace(/^cpd:/i, '').trim();
  if (!/^C\d{5}$/i.test(cleaned)) return null;
  return cleaned.toUpperCase();
}

export function extractKeggReactionId(rawId) {
  if (typeof rawId !== 'string') return null;
  const cleaned = rawId.trim().replace(/^rn:/i, '').trim();
  const match = cleaned.match(/^(R\d{5})(?:$|_)/i);
  return match ? match[1].toUpperCase() : null;
}

export function extractKeggEcId(rawId) {
  if (typeof rawId !== 'string') return null;
  const cleaned = rawId.trim().replace(/^(?:ec:|ec\s+)/i, '').trim();
  if (!/^\d+(?:\.\d+){3}$/.test(cleaned)) return null;
  return cleaned;
}

export function extractKeggEcIds(ecList) {
  let candidates;
  if (Array.isArray(ecList)) {
    candidates = ecList;
  } else if (typeof ecList === 'string') {
    candidates = ecList.split(',');
  } else {
    return [];
  }

  const seen = new Set();
  const result = [];
  for (const item of candidates) {
    const ecId = extractKeggEcId(item);
    if (ecId && !seen.has(ecId)) {
      seen.add(ecId);
      result.push(ecId);
    }
  }
  return result;
}

export function getNodeKeggLinks(node) {
  if (!node || typeof node !== 'object') return [];
  const nodeType = node.type || node.kind;
  const links = [];

  if (nodeType === 'compound') {
    const compoundId = [node.c_id, node.id].map(extractKeggCompoundId).find(Boolean);
    if (compoundId) {
      links.push({
        id: compoundId,
        kind: 'compound',
        label: compoundId,
        url: formatKeggUrl(compoundId),
      });
    }
  } else if (nodeType === 'reaction-in' || nodeType === 'reaction-out' || nodeType === 'reaction') {
    const reactionId = [
      node.r_id,
      node.reaction?.reaction_id,
      node.reaction?.reactionId,
      node.reactionId,
      node.label,
      node.reaction?.reaction,
      node.id,
    ]
      .map(extractKeggReactionId)
      .find(Boolean);

    if (reactionId) {
      links.push({
        id: reactionId,
        kind: 'reaction',
        label: reactionId,
        url: formatKeggUrl(reactionId),
      });
    }

    const seenEc = new Set();
    for (const ecField of [node.ec_id, node.reaction?.ec_list, node.ecList, node.ec_list]) {
      for (const ecId of extractKeggEcIds(ecField)) {
        if (!seenEc.has(ecId)) {
          seenEc.add(ecId);
          links.push({
            id: ecId,
            kind: 'ec',
            label: ecId,
            url: formatKeggUrl(ecId),
          });
        }
      }
    }
  } else if (nodeType === 'ec') {
    const ecId = [
      node.ec_id,
      node.ec,
      node.label,
      typeof node.id === 'string' ? node.id.replace(/^(?:ec_|EC_)/i, '') : null,
    ]
      .map(extractKeggEcId)
      .find(Boolean);

    if (ecId) {
      links.push({
        id: ecId,
        kind: 'ec',
        label: ecId,
        url: formatKeggUrl(ecId),
      });
    }
  } else {
    return [];
  }

  const seenUrls = new Set();
  const deduped = [];
  for (const link of links) {
    if (link.url && !seenUrls.has(link.url)) {
      seenUrls.add(link.url);
      deduped.push(link);
    }
  }
  return deduped;
}
