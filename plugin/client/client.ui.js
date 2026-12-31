// Shared presentation helpers. Each entry point explicitly supplies its own
// page loaders. The browser never loads the DSH session or microphone code.
window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.ui.js',
  factory() {
    return { create }

    function create({ React, web, sections }) {
      const h = React.createElement
      const { useCallback, useEffect, useMemo, useRef, useState } = React

      const API = web?.media || '/api/audio-workbench'
      const fetchAudio = web?.request || ((path, options) => fetch(API + path, options))
      const VERSION = web?.version || '1.0.0'
      const SAMPLE_RATE = 16000
      const MAX_IMPORT_BYTES = 500 * 1024 * 1024
      const MAX_RECORDING_MS = 4 * 60 * 60 * 1000
      const MAX_SIZE_LABEL = '500 MiB'
      const MAX_DURATION_LABEL = '4 小时'
      const TOO_LARGE_MESSAGE = `文件超过 ${MAX_SIZE_LABEL} 上限，请压缩或拆分后再导入。`
      const TOO_LONG_MESSAGE = `音频超过 ${MAX_DURATION_LABEL}上限，请拆分后再导入。`
      const SPEEDS = [1, 1.25, 1.5, 2]
      const LANGUAGES = [
        ['auto', '自动'],
        ['zh', '中文'],
        ['en', '英文'],
        ['yue', '粤语'],
        ['ja', '日文'],
        ['ko', '韩文'],
      ]

      // Token names come from DSH's theme sheet (dsh-client-ui-theme/design-platform.css):
      // label-* text, bg-layer-* surfaces, border-l* lines, state-* status. Anything else
      // silently falls back and drifts away from the host theme.
      const INK = 'var(--dsw-alias-label-primary, #1f2329)'
      const MUTED = 'var(--dsw-alias-label-secondary, #646a73)'
      const FAINT = 'var(--dsw-alias-label-tertiary, #8f959e)'
      const LINE = 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06))'
      const LINE_STRONG = 'var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1))'
      const LAYER = 'var(--dsw-alias-bg-layer-1, #ffffff)'
      const CARD = 'var(--dsw-alias-bg-layer-1, #ffffff)'
      const SOFT = 'var(--dsw-alias-bg-layer-2, #f2f3f5)'
      const BRAND = 'var(--dsw-alias-button-info-fill, #4176e6)'
      const ON_BRAND = 'var(--dsw-alias-label-on-color, #ffffff)'
      const LINK = 'var(--dsw-alias-link, #4176e6)'
      const DANGER = 'var(--dsw-alias-state-error-primary, #d83931)'
      const DANGER_BG = 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #d83931) 10%, transparent)'
      const SUCCESS = 'var(--dsw-alias-state-success-primary, #1f8f4e)'
      const SUCCESS_BG = 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #1f8f4e) 12%, transparent)'
      const WARN_BG = 'var(--dsw-alias-state-warn-tertiary, #fff8e6)'
      const WARN_LINE = 'var(--dsw-alias-state-warn-secondary, #f0dca8)'
      const WARN_INK = 'var(--dsw-alias-state-warn-label, #8a6100)'

      const styles = {
        root: {
          position: 'relative', display: 'flex', height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden',
          background: LAYER, color: INK,
          font: '13px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
        },
        header: {
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: '8px 12px', borderBottom: `1px solid ${LINE}`, flex: 'none', minHeight: 46, boxSizing: 'border-box',
        },
        heading: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 },
        title: { fontSize: 13, fontWeight: 600, margin: 0, whiteSpace: 'nowrap' },
        headerActions: { display: 'flex', alignItems: 'center', gap: 6 },
        iconButton: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26,
          border: `1px solid ${LINE}`, borderRadius: 7, background: SOFT, color: MUTED,
          cursor: 'pointer', padding: 0, flex: 'none',
        },
        importButton: {
          border: 'none', background: BRAND, color: ON_BRAND, borderRadius: 7,
          padding: '5px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap',
        },
        disabled: { opacity: 0.5, cursor: 'default' },
        progressTrack: { height: 2, background: 'transparent', flex: 'none' },
        progressFill: { height: '100%', background: BRAND, transition: 'width .2s ease' },
        banner: {
          display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 12px',
          background: DANGER_BG, color: DANGER, fontSize: 12,
          borderBottom: `1px solid ${LINE}`, flex: 'none',
        },
        bannerText: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
        bannerClose: {
          border: 'none', background: 'transparent', color: DANGER, cursor: 'pointer',
          fontSize: 14, lineHeight: 1, padding: 0, flex: 'none',
        },
        statusLine: { padding: '5px 12px', fontSize: 11, color: MUTED, overflowWrap: 'anywhere', borderBottom: `1px solid ${LINE}`, flex: 'none' },
        body: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' },
        listSection: { borderBottom: `1px solid ${LINE}`, flex: 'none', background: LAYER },
        listHead: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px 2px' },
        sectionLabel: { fontSize: 12, fontWeight: 600, color: MUTED },
        list: { maxHeight: 168, overflowY: 'auto', padding: '2px 6px 6px' },
        listEmpty: { padding: '10px 12px 12px', fontSize: 11, color: MUTED },
        listRow: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '6px 7px', borderRadius: 7,
          cursor: 'pointer', border: '1px solid transparent', outline: 'none',
        },
        listRowActive: { background: SOFT, borderColor: LINE_STRONG },
        listDot: { width: 6, height: 6, borderRadius: 3, background: LINE, flex: 'none' },
        listMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 },
        listTitle: { fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        listMeta: { fontSize: 10.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        listDelete: {
          border: 'none', background: 'transparent', color: FAINT, cursor: 'pointer',
          fontSize: 14, lineHeight: 1, padding: '0 2px', flex: 'none', opacity: 0.75,
        },
        linkButton: {
          border: 'none', background: 'transparent', color: LINK, cursor: 'pointer',
          fontSize: 'var(--rv-note-size, 11.5px)', padding: '2px 0', flex: 'none', fontWeight: 500,
        },
        player: { borderBottom: `1px solid ${LINE}`, padding: '9px 12px 8px', flex: 'none', background: CARD },
        playerMeta: { fontSize: 10.5, color: MUTED, flex: 'none', fontVariantNumeric: 'tabular-nums' },
        waveWrap: { position: 'relative', marginBottom: 5 },
        wave: { width: '100%', height: 44, display: 'block', cursor: 'crosshair', borderRadius: 4 },
        controls: { display: 'flex', alignItems: 'center', gap: 8 },
        playButton: {
          width: 30, height: 30, borderRadius: 15, border: 'none', background: BRAND, color: '#fff',
          cursor: 'pointer', fontSize: 11, display: 'inline-flex', alignItems: 'center',
          justifyContent: 'center', flex: 'none', padding: 0,
        },
        time: { fontVariantNumeric: 'tabular-nums', fontSize: 11, color: MUTED, letterSpacing: '0.01em' },
        speedButton: {
          border: `1px solid ${LINE}`, background: SOFT, color: MUTED, borderRadius: 6,
          fontSize: 10.5, padding: '1px 6px', cursor: 'pointer', fontVariantNumeric: 'tabular-nums',
        },
        downloadLink: { marginLeft: 'auto', fontSize: 10.5, color: MUTED, textDecoration: 'none', flex: 'none' },
        pane: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 20px' },
        toolbar: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 },
        row: { display: 'flex', alignItems: 'center', gap: 6 },
        spacer: { flex: 1 },
        input: {
          flex: 1, minWidth: 90, border: `1px solid ${LINE}`, borderRadius: 7,
          background: SOFT, color: INK, padding: '6px 9px', fontSize: 12, outlineOffset: 2,
        },
        inputRow: { display: 'flex', gap: 6, marginTop: 6 },
        settingsField: { display: 'grid', gap: 4, marginTop: 8, color: MUTED, fontSize: 11 },
        select: {
          border: `1px solid ${LINE}`, borderRadius: 7, background: SOFT,
          color: INK, padding: '5px 7px', fontSize: 12, outlineOffset: 2,
        },
        button: {
          border: `1px solid ${LINE}`, background: SOFT, color: INK, borderRadius: 7,
          padding: '5px 10px', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
        },
        ghostButton: {
          border: 'none', background: 'transparent', color: MUTED, borderRadius: 7,
          padding: '4px 6px', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
        },
        primaryButton: {
          border: 'none', background: BRAND, color: ON_BRAND, borderRadius: 7,
          padding: '6px 12px', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap',
        },
        link: { fontSize: 'var(--rv-note-size, 11.5px)', color: LINK, textDecoration: 'none' },
        badge: { fontSize: 10, padding: '1px 6px', borderRadius: 9, background: SOFT, color: MUTED, flex: 'none' },
        badgeDone: { background: SUCCESS_BG, color: SUCCESS },
        badgeError: { background: DANGER_BG, color: DANGER },
        badgeRunning: { background: SOFT, color: BRAND },
        progressOuter: { height: 4, borderRadius: 2, background: LINE, overflow: 'hidden', margin: '7px 0 3px' },
        progressInner: { height: '100%', background: BRAND, width: '0%', transition: 'width .2s ease' },
        segment: {
          display: 'flex', gap: 9, padding: '7px 6px', borderBottom: `1px solid ${LINE}`,
          background: 'transparent', cursor: 'default', borderRadius: 5, borderLeft: '2px solid transparent',
        },
        segmentActive: { background: SOFT, borderLeftColor: BRAND },
        segTime: {
          border: 'none', background: 'transparent', color: BRAND, fontSize: 10.5, padding: '1px 0',
          fontVariantNumeric: 'tabular-nums', cursor: 'pointer', flex: 'none', width: 40,
          textAlign: 'left', fontWeight: 500,
        },
        segText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 1.6, overflowWrap: 'anywhere' },
        segMeta: { fontSize: 10, color: MUTED, marginTop: 2 },
        segActions: { display: 'flex', alignItems: 'flex-start', gap: 6, flex: 'none', whiteSpace: 'nowrap' },
        tinyButton: {
          border: 'none', background: 'transparent', color: MUTED, fontSize: 'var(--rv-note-size, 11.5px)',
          cursor: 'pointer', padding: '2px',
        },
        textarea: {
          width: '100%', boxSizing: 'border-box', border: `1px solid ${LINE}`, borderRadius: 6,
          background: SOFT, color: INK, padding: 6, font: 'inherit', resize: 'vertical', outlineOffset: 2,
        },
        card: { border: `1px solid ${LINE}`, borderRadius: 8, background: CARD, padding: '9px 10px', marginBottom: 8 },
        cardTitle: { fontSize: 12, fontWeight: 600, margin: '0 0 5px', display: 'flex', alignItems: 'center', gap: 6 },
        muted: { color: MUTED, fontSize: 11, lineHeight: 1.7 },
        hint: { color: MUTED, fontSize: 10.5, lineHeight: 1.7, margin: '6px 0 0' },
        inlineError: { color: DANGER, fontSize: 11, lineHeight: 1.6 },
        exportRow: { display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 12, alignItems: 'center' },
        workspaceNav: {
          display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '2px 4px', padding: '6px 10px', borderBottom: `1px solid ${LINE}`,
          background: LAYER, flex: 'none',
        },
        workspaceRail: {
          display: 'flex', flexDirection: 'column', flex: '0 0 174px', minHeight: 0, boxSizing: 'border-box',
          gap: 4, padding: '0 10px 14px', background: SOFT, borderRight: `1px solid ${LINE}`, overflowY: 'auto',
        },
        wordmark: {
          display: 'flex', alignItems: 'center', gap: 8, flex: 'none', height: 60, padding: '0 10px',
          fontSize: 16, fontWeight: 650, letterSpacing: '-0.3px',
        },
        railItem: {
          display: 'flex', alignItems: 'center', gap: 11, padding: '10px 12px', flex: 'none',
          background: 'transparent', border: 'none', borderRadius: 8, cursor: 'pointer', color: MUTED,
          fontSize: 13, fontWeight: 500, lineHeight: 1.5, textAlign: 'left',
        },
        workspaceContent: {
          flex: '1 1 auto', display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden',
        },
        workspaceTab: {
          flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
          border: 'none', background: 'transparent', color: MUTED, borderRadius: 7,
          padding: '5px 2px', fontSize: 11.5, cursor: 'pointer', minWidth: 0, lineHeight: 1.4,
        },
        workspaceTabActive: { background: `color-mix(in srgb, ${BRAND} 10%, ${LAYER})`, color: LINK, fontWeight: 600 },
        home: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 },
        homeToolbar: {
          display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px 6px',
          borderBottom: `1px solid ${LINE}`, flex: 'none',
        },
        homeList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '4px 8px 16px' },
        homeRow: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '9px 8px', borderRadius: 8,
          cursor: 'pointer', border: `1px solid transparent`, outline: 'none', marginTop: 3,
        },
        homeRowTitle: { fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        homeEmpty: { display: 'flex', flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 },
        homeSection: { borderTop: `1px solid ${LINE}`, padding: '8px 12px 10px', maxHeight: '35%', overflowY: 'auto', flex: 'none' },
        review: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 },
        reviewBar: {
          display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px',
          borderBottom: `1px solid ${LINE}`, flex: 'none',
        },
        pageScroll: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 24px' },
        ttsTwoCol: { display: 'flex', gap: 12, alignItems: 'flex-start' },
        ttsStack: { display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'stretch' },
        ttsEditor: { flex: '1.15 1 0', minWidth: 0 },
        ttsHistoryWrap: { flex: '1 1 0', minWidth: 0 },
        ttsTextarea: {
          width: '100%', boxSizing: 'border-box', border: `1px solid ${LINE}`, borderRadius: 7,
          background: SOFT, color: INK, padding: 10, marginTop: 6, font: 'inherit', lineHeight: 1.7,
          resize: 'vertical', outlineOffset: 2, minHeight: 120,
        },
        ttsHead: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
        ttsRecord: { border: `1px solid ${LINE}`, borderRadius: 8, background: CARD, padding: '8px 9px', marginTop: 6 },
        ttsRecordHead: { display: 'flex', alignItems: 'center', gap: 6 },
        ttsRecordTitle: { flex: 1, minWidth: 0, fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        ttsRecordMeta: { fontSize: 10.5, color: MUTED, marginTop: 2 },
        ttsAudio: { width: '100%', height: 30, marginTop: 6 },
        warnCard: { background: WARN_BG, borderColor: WARN_LINE, color: WARN_INK },
        voiceGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(150px, 100%), 1fr))', gap: 8, marginTop: 6 },
        voiceCard: { border: `1px solid ${LINE}`, borderRadius: 8, background: CARD, padding: '9px 10px' },
        voiceName: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        voiceMeta: { fontSize: 10.5, color: MUTED, marginTop: 2 },
        voiceDesc: { fontSize: 10.5, color: MUTED, marginTop: 5, lineHeight: 1.6 },
        voiceVersion: { display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 6 },
        emptyState: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '26px 26px 40px', textAlign: 'center' },
        emptyIcon: { fontSize: 24, opacity: 0.5, marginBottom: 8 },
        emptyTitle: { fontSize: 12.5, fontWeight: 600, marginBottom: 4 },
        emptyText: { fontSize: 11, color: MUTED, lineHeight: 1.75, maxWidth: 260 },
        settingsTabs: {
          display: 'flex', flexWrap: 'wrap', gap: 2, padding: '4px 8px 0', borderBottom: `1px solid ${LINE}`,
          background: LAYER, flex: 'none',
        },
        settingsTab: {
          border: 'none', background: 'transparent', color: MUTED, fontSize: 12,
          padding: '7px 7px 8px', borderRadius: '7px 7px 0 0', cursor: 'pointer',
          borderBottom: '2px solid transparent', whiteSpace: 'nowrap',
        },
        settingsTabActive: { color: INK, fontWeight: 600, borderBottom: '2px solid ' + BRAND },
        settingsBody: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 24px' },
        settingsCard: {
          border: `1px solid ${LINE}`, borderRadius: 10, background: CARD,
          padding: 'var(--rv-card-padding, 10px 11px 12px)', marginBottom: 12, minWidth: 0, overflowWrap: 'anywhere',
        },
        settingsCardHead: {
          display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        },
        settingsCardTitle: { fontSize: 'var(--rv-heading-size, 13px)', fontWeight: 600, margin: 0 },
        settingsCardDesc: { color: MUTED, fontSize: 'var(--rv-note-size, 11px)', lineHeight: 1.7, margin: '3px 0 0' },
        field: { display: 'grid', gap: 4, marginTop: 9 },
        fieldLabel: { fontSize: 'var(--rv-note-size, 11px)', color: MUTED },
        fieldHint: { fontSize: 'var(--rv-note-size, 11px)', color: MUTED, lineHeight: 1.6 },
        details: { borderTop: '1px solid ' + LINE, marginTop: 12, paddingTop: 8, minWidth: 0 },
        summary: {
          display: 'list-item', listStylePosition: 'inside', cursor: 'pointer', color: MUTED,
          fontSize: 12, fontWeight: 500, lineHeight: 1.6, padding: '4px 0', overflowWrap: 'anywhere',
        },
        cacheRow: {
          display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0',
          borderTop: `1px solid ${LINE}`,
        },
        cacheMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 },
        cacheLabel: { fontSize: 11.5, fontWeight: 500 },
        cachePath: { fontSize: 10.5, color: MUTED, overflowWrap: 'anywhere', lineHeight: 1.5 },
        cacheSize: { fontSize: 10.5, color: MUTED, flex: 'none', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
        noticeCard: {
          border: `1px solid ${WARN_LINE}`, background: WARN_BG, color: WARN_INK,
          borderRadius: 8, padding: '8px 9px', marginTop: 10, fontSize: 11, lineHeight: 1.7,
        },
        badgeWarn: { background: WARN_BG, color: WARN_INK },
        badgeIdle: { background: SOFT, color: MUTED },
        pathBox: {
          border: `1px solid ${LINE}`, background: CARD, borderRadius: 7,
          padding: '6px 8px', marginTop: 5,
        },
        pathText: { fontSize: 10.5, color: INK, overflowWrap: 'anywhere', lineHeight: 1.6, display: 'block' },
        chipRow: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 },
        chip: { fontSize: 10, padding: '1px 7px', borderRadius: 9, background: SOFT, color: MUTED },
        buttonRow: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, alignItems: 'center', minWidth: 0 },
        aboutRow: { display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11, padding: '3px 0' },
        dropOverlay: {
          position: 'absolute', inset: 0, zIndex: 20, display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 6,
          background: `color-mix(in srgb, ${LAYER} 94%, transparent)`, pointerEvents: 'none',
          border: `2px dashed ${BRAND}`, borderRadius: 10,
        },
        dropTitle: { fontSize: 13, fontWeight: 600, color: LINK },
        dropText: { fontSize: 11, color: MUTED },
      }

      const iconGear = h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }),
      )

      const iconRefresh = h('svg', {
        width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('path', { d: 'M23 4v6h-6' }),
        h('path', { d: 'M1 20v-6h6' }),
        h('path', { d: 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15' }),
      )

      const loaded = new Map()
      const loading = new Map()
      async function loadSection(name) {
        if (loaded.has(name)) return
        if (loading.has(name)) return loading.get(name)
        // Several chat cards or both workbench surfaces can mount in one render.
        const pending = sections[name]().then(chunk => loaded.set(name, chunk.create(ui))).finally(() => loading.delete(name))
        loading.set(name, pending)
        return pending
      }

      function useSection(name) {
        const [failed, setFailed] = useState('')
        const [attempt, retry] = useState(0)
        const [, refresh] = useState(0)
        const components = loaded.get(name)
        useEffect(() => {
          if (components) return
          let live = true
          loadSection(name).then(() => {
            if (live) refresh(n => n + 1)
          }, () => { if (live) setFailed(name) })
          return () => { live = false }
        }, [name, attempt, components])
        if (components) return { components }
        return { placeholder: h('div', { style: styles.emptyState, role: 'status' },
          failed !== name ? '正在加载页面…' : h('button', {
            type: 'button', style: styles.button, onClick: () => { setFailed(''); retry(n => n + 1) },
          }, '页面加载失败，点击重试')) }
      }

      function lazyComponent(section, name) {
        return function Section(props) {
          const { components, placeholder } = useSection(section)
          return components ? h(components[name], props) : placeholder
        }
      }

      function Panel(props) {
        const { components, placeholder } = useSection('workbench')
        return components ? h(components.Workspace, props) : placeholder
      }

      const ListeningResults = lazyComponent('media', 'ListeningResults')

      function PageTabs({ label, items, active, onChange }) {
        const refs = useRef([])
        function move(event, index) {
          const n = items.length
          const next = { ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n, Home: 0, End: n - 1 }[event.key]
          if (!Number.isInteger(next)) return
          event.preventDefault()
          refs.current[next]?.focus()
          onChange(items[next].id)
        }
        return h('div', { style: styles.settingsTabs, role: 'tablist', 'aria-label': label },
          items.map(({ id, label }, index) => h('button', {
            key: id, type: 'button', role: 'tab', 'aria-selected': active === id, tabIndex: active === id ? 0 : -1,
            ref: node => { refs.current[index] = node }, onKeyDown: event => move(event, index),
            style: { ...styles.settingsTab, ...(active === id ? styles.settingsTabActive : {}) },
            onClick: () => onChange(id),
          }, label)),
        )
      }

      const forUse = (rows, use) => (rows || []).filter(row => row.uses.includes(use))
      const engineChoices = (rows, use) => forUse(rows, use).map(row => [row.id, row.name])
      const followUnavailable = '当前无法沿用 DSH 朗读，请检查朗读服务或为对话单独选择 V5 Turbo。'

      function voiceName(voice) {
        return voice.id?.startsWith('win-')
          ? voice.name.replace(/^Microsoft (.+) Desktop$/, '$1').replace(/^Huihui$/i, '慧慧')
          : voice.name
      }

      function voiceLanguage(code) {
        const locale = String(code || '').toLowerCase().split(/[-_]/)[0]
        return LANGUAGES.find(([key]) => key === locale)?.[1] || code
      }

      function voiceLabel(voice) {
        if (!voice) return ''
        const language = voice.language !== 'auto' && voiceLanguage(voice.language)
        return language ? voiceName(voice) + ' · ' + language : voiceName(voice)
      }

      function VoiceSelect({ label, caption = label, value, choices, onChange, disabled }) {
        return h('label', { style: { ...styles.field, minWidth: 0 } },
          h('span', { style: styles.fieldLabel }, caption),
          h('select', {
            'aria-label': label, value, disabled: disabled || !choices.length,
            style: { ...styles.select, minWidth: 0, width: '100%', height: 31, textOverflow: 'ellipsis' },
            onChange: event => onChange(event.target.value),
          }, choices.length ? choices.map(([v, name, unavailable]) => h('option', { key: v, value: v, disabled: Boolean(unavailable) }, name)) : h('option', { value: '' }, '暂无可选项')),
        )
      }

      function VoiceToggle({ label, hint, value, onChange, disabled }) {
        return h('label', { style: { display: 'flex', alignItems: 'center', gap: 9, marginTop: 10, cursor: disabled ? 'default' : 'pointer' } },
          h('span', { style: { flex: 1, minWidth: 0, fontSize: 12 } }, label,
            hint ? h('span', { style: { ...styles.fieldHint, display: 'block', color: MUTED } }, hint) : null),
          h('input', {
            type: 'checkbox', role: 'switch', 'aria-label': label, disabled, checked: Boolean(value),
            onChange: event => onChange(event.target.checked),
            style: {
              appearance: 'none', width: 30, height: 18, borderRadius: 20, margin: 0, border: 0, flex: 'none',
              cursor: 'inherit', outlineOffset: 3, backgroundColor: value ? BRAND : `color-mix(in srgb, ${MUTED} 38%, ${SOFT})`,
              backgroundImage: 'radial-gradient(circle, white 6px, transparent 6.7px)',
              backgroundSize: '18px 18px', backgroundRepeat: 'no-repeat', backgroundPosition: value ? 'right center' : 'left center',
              transition: 'background-position .12s, background-color .12s',
            },
          }),
        )
      }

      const twoColumns = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 12 }
      const voiceGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(126px,100%),1fr))', gap: '0 9px' }
      function useEngineCatalog(provider, token, library = false) {
        const [result, setResult] = useState(null)
        useEffect(() => {
          if (!provider) return
          let live = true
          const controller = new AbortController()
          const endpoint = library ? '/voices' : '/tts'
          request(`${endpoint}?provider=${encodeURIComponent(provider)}${token > 0 ? '&refresh=1' : ''}`, { signal: controller.signal })
            .then(data => { if (live) setResult({ ...data, provider }) })
            .catch(err => { if (live) setResult({ provider, engine: { available: false, message: err.message } }) })
          return () => { live = false; controller.abort() }
        }, [provider, token, library])
        return result?.provider === provider ? result : null
      }

      const callModes = [['smart', '智能插话'], ['steer', '即时引导'], ['queue', '排队执行']]

      const clipSeconds = ms => Math.round(ms) / 1000
      // ---------------------------------------------------------------------
      // Shared controls

      function SettingsCard({ title, description, badge, children }) {
        return h('section', { style: styles.settingsCard },
          h('div', { style: styles.settingsCardHead },
            h('h3', { style: styles.settingsCardTitle }, title),
            badge || null,
          ),
          description ? h('p', { style: styles.settingsCardDesc }, description) : null,
          children,
        )
      }

      function StatusBadge({ tone, children }) {
        const toneStyle = tone === 'ok' ? styles.badgeDone
          : tone === 'bad' ? styles.badgeError
            : tone === 'warn' ? styles.badgeWarn
              : styles.badgeIdle
        return h('span', { style: { ...styles.badge, ...toneStyle } }, children)
      }

      function useGlobalProfile() {
        const [settings, setSettings] = useState()
        const [error, setError] = useState('')
        const voice = useMemo(() => ({
          async profile(patch) {
            const data = await request('/voice/profile', patch && jsonPost(patch))
            setSettings(before => before?.revision > data.settings.revision ? before : data.settings)
            return data
          },
        }), [])
        useEffect(() => {
          let live = true
          void voice.profile().catch(err => { if (live) setError(err.message) })
          return () => { live = false }
        }, [voice])
        return { voice, settings, error, setError }
      }

      function aboutRow(label, value, title) {
        return h('div', { style: styles.aboutRow },
          h('span', null, label),
          h('span', { style: { ...styles.muted, textAlign: 'right', overflowWrap: 'anywhere', maxWidth: '68%' }, title }, value),
        )
      }

      const evidenceSources = {
        speakers: '发言', transcript: '转写', dsp: '测量', ced: '分类候选', model: '初听', review: '复听', video: '画面',
      }
      const checkStates = {
        confirmed: '复听有对应标记', unresolved: '复听仍有分歧', failed: '复听失败',
        rejected: '与数字静音矛盾', 'not-reviewed': '待核实',
      }
      // ---------------------------------------------------------------------
      // Helpers

      function sessionPath(path, sessionId, params) {
        const query = new URLSearchParams(params)
        if (sessionId) query.set('sessionId', sessionId)
        return query.size ? path + '?' + query : path
      }

      // Readers handle their own errors. Don't invalidate a slow response with another poll.
      function usePolling(active, read) {
        useEffect(() => {
          if (!active) return
          async function poll() {
            await read()
            if (timer !== null) timer = setTimeout(poll, 900)
          }
          let timer = setTimeout(poll, 900)
          return () => { clearTimeout(timer); timer = null }
        }, [active, read])
      }

      function useOnFocus(refresh) {
        useEffect(() => {
          const onFocus = () => { if (!document.hidden) refresh() }
          window.addEventListener('focus', onFocus)
          if (web) window.addEventListener('realvoice:change', onFocus)
          document.addEventListener('visibilitychange', onFocus)
          return () => {
            window.removeEventListener('focus', onFocus)
            if (web) window.removeEventListener('realvoice:change', onFocus)
            document.removeEventListener('visibilitychange', onFocus)
          }
        }, [refresh])
      }

      async function request(path, init) {
        if ((!init?.method || init.method === 'GET') && path.includes('sessionId=')) {
          const id = new URL(path, 'http://workbench.local').searchParams.get('sessionId')
          const ready = id && ui.voiceRuntime?.whenOpen(id)
          if (ready && !(await ready)) throw new Error('会话已切换，请在当前会话重试。')
          init?.signal?.throwIfAborted()
        }
        const response = await fetchAudio(path, {
          credentials: 'same-origin',
          cache: 'no-store',
          ...init,
        })
        const type = response.headers.get('content-type') || ''
        if (!type.includes('application/json')) {
          const text = await response.text().catch(() => '')
          if (!response.ok) throw new Error(describeError({ error: text }, response.status))
          return text
        }
        const body = await response.json().catch(() => null)
        if (!response.ok) throw Object.assign(new Error(describeError(body, response.status)), { code: body?.error })
        return body
      }

      function encodeWav(samples) {
        const buffer = new ArrayBuffer(44 + samples.length * 2)
        const view = new DataView(buffer)
        writeAscii(view, 0, 'RIFF')
        view.setUint32(4, 36 + samples.length * 2, true)
        writeAscii(view, 8, 'WAVE')
        writeAscii(view, 12, 'fmt ')
        view.setUint32(16, 16, true)
        view.setUint16(20, 1, true)
        view.setUint16(22, 1, true)
        view.setUint32(24, SAMPLE_RATE, true)
        view.setUint32(28, SAMPLE_RATE * 2, true)
        view.setUint16(32, 2, true)
        view.setUint16(34, 16, true)
        writeAscii(view, 36, 'data')
        view.setUint32(40, samples.length * 2, true)
        for (let i = 0; i < samples.length; i += 1) {
          const sample = Math.max(-1, Math.min(1, samples[i]))
          view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
        }
        return new Blob([buffer], { type: 'audio/wav' })
      }

      function writeAscii(view, offset, text) {
        for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
      }

      function describeError(body, status) {
        const code = body && body.error
        const message = body && body.message
        if (code === 'unknown-session') return '会话未就绪，请重新打开面板。'
        if (code === 'too-large') return TOO_LARGE_MESSAGE
        if (code === 'audio-too-long') return TOO_LONG_MESSAGE
        if (code === 'invalid-wav') return '音频格式不被接受；请重试或换一个文件。'
        if (code === 'not-found') return message || '录音或合成记录不存在，可能已被移动或删除。'
        if (code === 'no-transcript') return '还没有可用的转写，请先完成转写。'
        if (code === 'speech-unavailable') return message || '本地转写服务未加载。'
        if (code === 'session-unavailable') return message || '当前主会话不可用，请先打开或恢复这个会话。'
        if (code === 'no-running-task') return '没有正在运行的任务。'
        if (code === 'transcribe-failed') return message || '转写启动失败。'
        if (code === 'prepare-failed') return message || '模型准备失败。'
        if (code === 'path-not-absolute') return '请填写完整的绝对路径，例如 D:\\录音归档。'
        if (code === 'path-too-long') return '路径太长，请换一个更短的目录。'
        if (code === 'not-a-directory') return '这个路径是一个文件，请选择目录。'
        if (code === 'cannot-create') return '无法创建目录，请检查父目录权限。'
        if (code === 'not-writable') return '这个目录不可写，请换一个位置。'
        if (code === 'data-dir-unwritable') return message || '数据目录不可写，请在设置里换一个目录。'
        if (code === 'picker-unavailable') return '当前环境没有系统目录选择框，请手动输入路径。'
        if (code === 'picker-deferred') return '当前环境不支持系统目录选择框，请手动输入路径。'
        if (code === 'picker-timeout') return '选择目录超时了，请重试。'
        if (code === 'picker-failed') return message || '打开目录选择框失败。'
        if (code === 'tts-unavailable') return message || '文本合成引擎尚未配置或不可用。'
        if (code === 'tts-busy') return message || '已有一条合成任务在运行，请稍候。'
        if (code === 'tts-too-long') return message || '文本太长，请缩短后再试。'
        if (code === 'tts-empty') return '请输入要合成的文本。'
        if (code === 'tts-bad-voice') return message || '所选音色不可用，请换一个。'
        if (code === 'tts-bad-model') return message || '所选模型不可用，请重新选择。'
        if (code === 'bad-tts-id') return '合成记录 ID 无效。'
        if (message) return message
        if (status === 401 || status === 403) return '本地服务拒绝了这次请求，请刷新页面。'
        return `请求失败（HTTP ${status}${code ? ` · ${code}` : ''}）。`
      }

      function progressBar(ratio) {
        const percent = Math.max(0, Math.min(100, Math.round((Number(ratio) || 0) * 100)))
        return h('div', { style: styles.progressOuter }, h('div', { style: { ...styles.progressInner, width: `${percent}%` } }))
      }

      function statusLabel(status) {
        if (status === 'done') return '已转写'
        if (status === 'running') return '转写中'
        if (status === 'failed') return '失败'
        if (status === 'cancelled') return '已取消'
        if (status === 'interrupted') return '已中断'
        return '未转写'
      }

      function displayText(segment) {
        return segment.editedText == null ? segment.text : segment.editedText
      }

      function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value))
      }

      function formatDuration(ms) {
        const total = Math.max(0, Math.round(Number(ms || 0) / 1000))
        const hours = Math.floor(total / 3600)
        const minutes = Math.floor((total % 3600) / 60)
        const seconds = total % 60
        if (hours > 0) return `${hours} 小时 ${minutes} 分`
        return minutes > 0 ? `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒` : `${seconds} 秒`
      }

      function formatClock(seconds) {
        const total = Math.max(0, Math.floor(Number(seconds) || 0))
        const hours = Math.floor(total / 3600)
        const minutes = Math.floor((total % 3600) / 60)
        const rest = total % 60
        if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
        return `${minutes}:${String(rest).padStart(2, '0')}`
      }

      function formatBytes(bytes) {
        const value = Number(bytes || 0)
        if (value < 1024) return `${value} B`
        if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
        if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(1) + ' GB'
        return (value / (1024 * 1024)).toFixed(1) + ' MB'
      }

      function formatDate(value) {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return ''
        return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      }

      const voicePath = (path, id, params) => sessionPath('/voice/' + path, id, params)
      const jsonPost = (body, signal) => ({
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      })
      const requestKey = () => {
        if (crypto.randomUUID) return crypto.randomUUID()
        const bytes = crypto.getRandomValues(new Uint8Array(16))
        bytes[6] = (bytes[6] & 15) | 64
        bytes[8] = (bytes[8] & 63) | 128
        const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
        return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
      }

      function voiceIcon(type = 'wave', size = 18) {
        const path = type === 'stop' ? 'M6 6h12v12H6z'
          : type === 'read' ? 'M3 16v-4a9 9 0 0 1 18 0v4M3 14a2 2 0 0 1 2-2h2v8H5a2 2 0 0 1-2-2zm18 0a2 2 0 0 0-2-2h-2v8h2a2 2 0 0 0 2-2z'
          : 'M3 10v4M7.5 6v12M12 3v18m4.5-14v10M21 10v4'
        return h('svg', {
          viewBox: '0 0 24 24', width: size, height: size, fill: type === 'stop' ? 'currentColor' : 'none',
          stroke: 'currentColor', strokeWidth: type === 'read' ? 1.7 : 2.1, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        }, h('path', { d: path }))
      }

      const ui = {
        React, h, API, web, fetchAudio, VERSION, SAMPLE_RATE, MAX_IMPORT_BYTES, MAX_RECORDING_MS, MAX_SIZE_LABEL,
        MAX_DURATION_LABEL, TOO_LARGE_MESSAGE, TOO_LONG_MESSAGE, SPEEDS, LANGUAGES, INK, MUTED, LINE,
        LINE_STRONG, CARD, BRAND, LINK, DANGER, SUCCESS, SUCCESS_BG, styles, iconGear, iconRefresh,
        SOFT, WARN_BG, WARN_INK, evidenceSources, checkStates, sessionPath, usePolling, useOnFocus,
        useSection, PageTabs, forUse, engineChoices, followUnavailable,
        voiceName, voiceLanguage, voiceLabel, VoiceSelect, VoiceToggle, twoColumns, voiceGrid,
        useEngineCatalog, callModes, clipSeconds, SettingsCard, StatusBadge, useGlobalProfile, aboutRow,
        ListeningResults, request, encodeWav, describeError, progressBar, statusLabel, displayText,
        formatDuration, formatClock, formatBytes, formatDate, voicePath, jsonPost,
        requestKey, voiceIcon, FAINT, ON_BRAND, lazyComponent, Panel, loadSection,
      }
      return ui
    }
  },
})
