import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { ACCENT_PRESETS } from '@notes-app/common';
import { useStore } from '../store.js';
import {
  buildElements,
  neighbourhood,
  filterByRelTypes,
  getRelTypes,
  elementsSignature,
  pinchDepthStep,
} from '@notes-app/graph';
import type { GraphElement } from '@notes-app/graph';
import { useBack } from '../back.js';
import { NoteEditor } from './NoteEditor.js';
import { GraphRelationsPanel } from './GraphRelationsPanel.js';

// Register fcose once at module load
cytoscape.use(fcose);

/** In the full-vault view edge labels appear from this zoom level on, to limit clutter. */
const EDGE_LABEL_MIN_ZOOM = 1;

interface TooltipState {
  x: number;
  y: number;
  title: string;
  backlinkCount: number;
}

export function GraphView() {
  const { notes, activeNoteId, activeNoteContent, editorSession, accent, theme } = useStore();
  const { selectNote, setGraphOpen, flushPendingEdits } = useStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);

  const [focalId, setFocalId] = useState<string | null>(activeNoteId);
  // Notes whose neighbourhood is shown; grows by one hop per tapped node.
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(activeNoteId !== null ? [activeNoteId] : [])
  );
  // Tapped notes whose navigation is still in flight
  const tappedRef = useRef(new Set<string>());
  // Opened without a note it is the full graph, and clicking a node keeps it that way.
  const [showFull, setShowFull] = useState(activeNoteId === null);
  const [selectedRelTypes, setSelectedRelTypes] = useState<string[]>([]);
  const [relTypeQuery, setRelTypeQuery] = useState('');
  const [depth, setDepth] = useState(1);
  // Node whose relationships are listed; set by clicking it
  const [panelId, setPanelId] = useState<string | null>(null);
  // Zoom at which the current layout was first shown, the reference for pinching
  const overviewZoomRef = useRef(1);
  const pinchedRef = useRef(false);
  /** The user has zoomed, panned or tapped, so the view must not jump any more. */
  const touchedRef = useRef(false);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  // The panel holds the only copy of text that is not saved yet, so it stays while a save
  // runs or if it fails.
  const closePanel = useCallback(async () => {
    if (await flushPendingEdits()) setPanelId(null);
  }, [flushPendingEdits]);

  useBack(panelId !== null, () => void closePanel(), { isView: true });

  // A note opened from elsewhere (sidebar, palette) restarts the expansion there.
  const previousActiveRef = useRef(activeNoteId);
  useEffect(() => {
    if (activeNoteId === previousActiveRef.current) return;
    const hadNote = previousActiveRef.current !== null;
    previousActiveRef.current = activeNoteId;
    if (activeNoteId === null || tappedRef.current.delete(activeNoteId)) return;
    setFocalId(activeNoteId);
    setExpandedIds(new Set([activeNoteId]));
    setDepth(1);
    setPanelId(null);
    // The first note opened from elsewhere gets the default focused view.
    if (!hadNote) setShowFull(false);
  }, [activeNoteId]);

  // Clicking a node: add its neighbours, list its relationships and open the note
  const focusNode = useCallback(async (id: string) => {
    // Another node takes the editor of the panel away.
    if (!(await flushPendingEdits())) return;
    if (id !== previousActiveRef.current) tappedRef.current.add(id);
    setFocalId(id);
    setPanelId(id);
    setExpandedIds((prev) => (prev.has(id) ? prev : new Set([...prev, id])));
    void selectNote(id);
  }, [selectNote, flushPendingEdits]);

  // Without a note to centre on, only the full view makes sense
  const fullView = showFull || focalId === null;

  // Derive the accent colour directly from the store preset
  const accentRgb = useMemo((): string => {
    const preset = ACCENT_PRESETS.find((p) => p.key === accent);
    if (!preset) return 'rgb(217, 70, 239)';
    const hex = preset.value;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgb(${r}, ${g}, ${b})`;
  }, [accent]);

  // Build full element set from corpus
  const allElements = useMemo(() => buildElements(notes), [notes]);

  // Available relationship types (for filter chips)
  const availableRelTypes = useMemo(() => getRelTypes(allElements), [allElements]);

  // Whether another level of neighbours would add anything
  const canExpand = useMemo(
    () =>
      !fullView &&
      neighbourhood(allElements, expandedIds, depth + 1).length >
        neighbourhood(allElements, expandedIds, depth).length,
    [allElements, expandedIds, fullView, depth]
  );

  // Compute the elements to display after depth + rel-type filtering
  const filteredElements = useMemo((): GraphElement[] => {
    let els = allElements;
    if (!fullView) {
      els = neighbourhood(els, expandedIds, depth);
    }
    if (selectedRelTypes.length > 0) {
      els = filterByRelTypes(els, selectedRelTypes);
    }
    return els;
  }, [allElements, expandedIds, depth, fullView, selectedRelTypes]);

  // Keep the previous array while nothing visible changes: a new one rebuilds the
  // graph, which would lose pan and zoom on every unrelated note or sync update.
  const signature = elementsSignature(filteredElements);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const displayElements = useMemo(() => filteredElements, [signature]);

  // Mount / reinit Cytoscape whenever the displayed elements or focal style change.
  // The entire instance is destroyed and recreated so fcose can re-lay out cleanly.
  useEffect(() => {
    if (!containerRef.current) return;

    const isDark = theme === 'dark';
    const nodeColor = isDark ? '#3f3f46' : '#e4e4e7';    // zinc-700 / zinc-200
    const nodeLabelColor = isDark ? '#e4e4e7' : '#18181b'; // zinc-200 / zinc-900
    const edgeColor = isDark ? '#52525b' : '#a1a1aa';    // zinc-600 / zinc-400
    const edgeLabelColor = isDark ? '#71717a' : '#52525b'; // zinc-500 / zinc-600

    const cy = cytoscape({
      container: containerRef.current,
      elements: displayElements as cytoscape.ElementDefinition[],
      style: [
        {
          selector: 'node',
          style: {
            'background-color': nodeColor,
            'label': 'data(label)',
            'color': nodeLabelColor,
            'font-size': 14,
            'text-valign': 'center',
            'text-halign': 'center',
            'width': 36,
            'height': 36,
          },
        },
        {
          // Focal node gets the accent colour and is slightly larger
          selector: 'node.focal',
          style: {
            'background-color': accentRgb,
            'width': 48,
            'height': 48,
            'font-size': 18,
          },
        },
        {
          selector: 'node:selected',
          style: {
            'border-width': 3,
            'border-color': accentRgb,
          },
        },
        {
          selector: 'edge',
          style: {
            'width': 1.5,
            'line-color': edgeColor,
            'target-arrow-color': edgeColor,
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
            'label': 'data(label)',
            'font-size': 10,
            'color': edgeLabelColor,
            'text-rotation': 'autorotate',
            'text-opacity': 0,
          },
        },
        {
          selector: 'edge.show-label',
          style: { 'text-opacity': 1 },
        },
      ],
      layout: { name: 'fcose', animate: false } as cytoscape.LayoutOptions,
      userZoomingEnabled: true,
      userPanningEnabled: true,
      boxSelectionEnabled: false,
    });

    cyRef.current = cy;
    overviewZoomRef.current = cy.zoom();
    touchedRef.current = false;
    cy.on('tapstart scrollzoom', () => {
      touchedRef.current = true;
    });
    // E.g. the keyboard of a phone was still closing when the graph was opened.
    cy.on('resize', () => {
      if (touchedRef.current) return;
      cy.fit();
      overviewZoomRef.current = cy.zoom();
    });
    cy.on('pinchzoom', () => {
      pinchedRef.current = true;
    });

    // The neighbour view has few edges, so labels stay on; the full view depends on zoom.
    const updateEdgeLabels = () => {
      cy.edges().toggleClass('show-label', !fullView || cy.zoom() >= EDGE_LABEL_MIN_ZOOM);
    };
    updateEdgeLabels();
    cy.on('zoom', updateEdgeLabels);

    cy.on('tap', 'node', (evt) => void focusNode(evt.target.data('id') as string));

    // Hover: show custom tooltip
    cy.on('mouseover', 'node', (evt) => {
      const node = evt.target as cytoscape.NodeSingular;
      const title = node.data('title') as string;
      // Count backlinks within the displayed subgraph
      const backlinkCount = cy.edges(`[target = "${node.id()}"]`).length;
      const pos = node.renderedPosition();
      setTooltip({ x: pos.x + 52, y: pos.y - 24, title, backlinkCount });
    });

    cy.on('mouseout', 'node', () => {
      setTooltip(null);
    });

    return () => {
      setTooltip(null);
      cy.destroy();
      cyRef.current = null;
    };
  }, [displayElements, fullView, accentRgb, theme, focusNode]);

  // The focal node is only a class, so moving the focus keeps the layout.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.nodes().removeClass('focal');
    if (focalId !== null) cy.getElementById(focalId).addClass('focal');
  }, [focalId, displayElements, fullView, accentRgb, theme, focusNode]);

  // Pinching past the normal zoom range changes the depth of the neighbour view.
  const endPinch = () => {
    const cy = cyRef.current;
    if (!pinchedRef.current || !cy) return;
    pinchedRef.current = false;
    if (fullView) return;
    const step = pinchDepthStep(cy.zoom(), overviewZoomRef.current);
    if (step === 1 && canExpand) setDepth(depth + 1);
    if (step === -1 && depth > 1) setDepth(depth - 1);
  };

  const toggleRelType = useCallback((type: string) => {
    setSelectedRelTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  }, []);

  const zoomIn = useCallback(() => {
    const cy = cyRef.current;
    touchedRef.current = true;
    if (cy) cy.zoom(cy.zoom() * 1.25);
  }, []);

  const zoomOut = useCallback(() => {
    const cy = cyRef.current;
    touchedRef.current = true;
    if (cy) cy.zoom(cy.zoom() / 1.25);
  }, []);

  const fitView = useCallback(() => {
    cyRef.current?.fit();
  }, []);

  const matchesQuery = (type: string) => type.toLowerCase().includes(relTypeQuery.trim().toLowerCase());
  // Selected types stay listed, so a filter can always be switched off again.
  const relTypeChips = [...new Set([...availableRelTypes, ...selectedRelTypes])].filter(
    (type) => matchesQuery(type) || selectedRelTypes.includes(type)
  );
  const applyRelTypeQuery = () => {
    const matches = relTypeQuery.trim() ? availableRelTypes.filter(matchesQuery) : [];
    if (matches.length > 0 || !relTypeQuery.trim()) setSelectedRelTypes(matches);
  };

  return (
    <div className="flex flex-col flex-1 overflow-hidden bg-white dark:bg-zinc-950">
      {/* Controls bar */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-zinc-200 dark:border-zinc-800 flex-wrap shrink-0">
        {/* Depth toggle */}
        <button
          onClick={() => setShowFull((v) => !v)}
          className={`px-2 py-1 text-xs rounded-sm border transition-colors ${
            fullView
              ? 'border-accent bg-accent/20 text-zinc-900 dark:text-white'
              : 'border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200'
          }`}
        >
          {fullView ? 'Full graph' : 'Neighbours'}
        </button>

        {!fullView && (
          <span className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">
            <button
              title="Less depth"
              disabled={depth <= 1}
              onClick={() => setDepth(depth - 1)}
              className="px-2 py-1 rounded-sm border border-zinc-300 dark:border-zinc-700 disabled:opacity-40"
            >
              −
            </button>
            <span data-testid="graph-depth">Depth {depth}</span>
            <button
              title="More depth"
              disabled={!canExpand}
              onClick={() => setDepth(depth + 1)}
              className="px-2 py-1 rounded-sm border border-zinc-300 dark:border-zinc-700 disabled:opacity-40"
            >
              +
            </button>
          </span>
        )}

        {/* Rel-type search and filter chips */}
        {(availableRelTypes.length > 0 || selectedRelTypes.length > 0) && (
          <input
            type="search"
            aria-label="Search relationship types"
            placeholder="Relationship type…"
            value={relTypeQuery}
            onChange={(e) => setRelTypeQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyRelTypeQuery();
              if (e.key === 'Escape') {
                setRelTypeQuery('');
                setSelectedRelTypes([]);
              }
            }}
            className="w-36 px-2 py-1 text-xs rounded-sm border border-zinc-300 dark:border-zinc-700 bg-transparent outline-hidden focus:border-accent"
          />
        )}
        {relTypeChips.map((type) => (
          <button
            key={type}
            onClick={() => toggleRelType(type)}
            className={`px-2 py-1 text-xs rounded-sm border transition-colors ${
              selectedRelTypes.includes(type)
                ? 'border-accent bg-accent/20 text-zinc-900 dark:text-white'
                : 'border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200'
            }`}
          >
            {type}
          </button>
        ))}

        <div className="flex-1" />

        {/* Zoom controls */}
        <button
          title="Zoom in"
          onClick={zoomIn}
          className="p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors font-mono text-sm leading-none"
        >
          +
        </button>
        <button
          title="Zoom out"
          onClick={zoomOut}
          className="p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors font-mono text-sm leading-none"
        >
          −
        </button>
        <button
          title="Fit to view"
          onClick={fitView}
          className="p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-xs leading-none"
        >
          ⊡
        </button>
        <button
          title="Close graph (Ctrl+G)"
          onClick={() => setGraphOpen(false)}
          className="p-1.5 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors text-xs leading-none"
        >
          ✕
        </button>
      </div>

      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {/* Graph canvas + tooltip, both positioned within this relative container */}
        <div className="flex-1 relative overflow-hidden" onTouchEndCapture={endPinch} onTouchCancelCapture={endPinch}>
          {/* Cytoscape makes its own container `position: relative`, so another element fills the area. */}
          <div className="absolute inset-0">
            <div ref={containerRef} className="h-full" />
          </div>

          {tooltip !== null && (
            <div
              className="absolute pointer-events-none z-10 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-sm px-2 py-1.5 text-xs text-zinc-800 dark:text-zinc-200 shadow-lg max-w-48"
              style={{ left: tooltip.x, top: tooltip.y }}
            >
              <div className="font-medium truncate">{tooltip.title}</div>
              {tooltip.backlinkCount > 0 && (
                <div className="text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {tooltip.backlinkCount} backlink{tooltip.backlinkCount !== 1 ? 's' : ''}
                </div>
              )}
            </div>
          )}
        </div>

        {panelId !== null && (
          <GraphRelationsPanel
            notes={notes}
            noteId={panelId}
            onFocus={(id) => void focusNode(id)}
            onOpen={() => {
              void selectNote(panelId);
              void setGraphOpen(false);
            }}
            onClose={() => void closePanel()}
          >
            {panelId === activeNoteId && activeNoteContent !== null && (
              // No focus: it would open the keyboard of a phone with every tapped node.
              <NoteEditor
                key={editorSession}
                content={activeNoteContent}
                noteId={activeNoteId}
                autoFocus={false}
              />
            )}
          </GraphRelationsPanel>
        )}
      </div>
    </div>
  );
}
