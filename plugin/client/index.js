window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const API = '/api/audio-workbench'
    const VERSION = '0.28.0'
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
      statusLine: { padding: '5px 12px', fontSize: 11, color: MUTED, borderBottom: `1px solid ${LINE}`, flex: 'none' },
      body: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' },
      listSection: { borderBottom: `1px solid ${LINE}`, flex: 'none', background: LAYER },
      listHead: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px 2px' },
      sectionLabel: { fontSize: 11, fontWeight: 600, color: FAINT, letterSpacing: '0.02em' },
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
        fontSize: 11, padding: 0, flex: 'none', fontWeight: 500,
      },
      player: { borderBottom: `1px solid ${LINE}`, padding: '9px 12px 8px', flex: 'none', background: CARD },
      playerHead: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
      playerTitle: {
        fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', minWidth: 0,
      },
      playerMeta: { fontSize: 10.5, color: MUTED, flex: 'none', fontVariantNumeric: 'tabular-nums' },
      waveWrap: { position: 'relative', margin: '7px 0 5px' },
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
        background: SOFT, color: INK, padding: '5px 8px', fontSize: 12, outline: 'none',
      },
      inputRow: { display: 'flex', gap: 6, marginTop: 6 },
      settingsField: { display: 'grid', gap: 4, marginTop: 8, color: MUTED, fontSize: 11 },
      select: {
        border: `1px solid ${LINE}`, borderRadius: 7, background: SOFT,
        color: INK, padding: '4px 6px', fontSize: 12, outline: 'none',
      },
      button: {
        border: `1px solid ${LINE}`, background: SOFT, color: INK, borderRadius: 7,
        padding: '4px 9px', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      ghostButton: {
        border: 'none', background: 'transparent', color: MUTED, borderRadius: 7,
        padding: '4px 6px', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      primaryButton: {
        border: 'none', background: BRAND, color: ON_BRAND, borderRadius: 7,
        padding: '5px 11px', fontSize: 11.5, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      link: { fontSize: 10.5, color: MUTED, textDecoration: 'none' },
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
      segActions: { display: 'flex', flexDirection: 'column', gap: 2, flex: 'none', whiteSpace: 'nowrap' },
      tinyButton: {
        border: 'none', background: 'transparent', color: FAINT, fontSize: 10,
        cursor: 'pointer', padding: '0 2px',
      },
      textarea: {
        width: '100%', boxSizing: 'border-box', border: `1px solid ${LINE}`, borderRadius: 6,
        background: SOFT, color: INK, padding: 6, font: 'inherit', resize: 'vertical', outline: 'none',
      },
      card: { border: `1px solid ${LINE}`, borderRadius: 8, background: CARD, padding: '9px 10px', marginBottom: 8 },
      cardTitle: { fontSize: 12, fontWeight: 600, margin: '0 0 5px', display: 'flex', alignItems: 'center', gap: 6 },
      muted: { color: MUTED, fontSize: 11, lineHeight: 1.7 },
      hint: { color: MUTED, fontSize: 10.5, lineHeight: 1.7, margin: '6px 0 0' },
      inlineError: { color: DANGER, fontSize: 11, lineHeight: 1.6 },
      exportRow: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12, alignItems: 'center' },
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
      homeEmpty: { padding: '34px 20px', textAlign: 'center', color: MUTED, fontSize: 11, lineHeight: 1.8 },
      homeSection: { borderTop: `1px solid ${LINE}`, padding: '8px 12px 10px', background: SOFT, flex: 'none' },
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
        background: SOFT, color: INK, padding: 8, marginTop: 6, font: '12.5px/1.7 inherit',
        resize: 'vertical', outline: 'none', minHeight: 120,
      },
      ttsHead: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
      ttsRecord: { border: `1px solid ${LINE}`, borderRadius: 8, background: CARD, padding: '8px 9px', marginTop: 6 },
      ttsRecordHead: { display: 'flex', alignItems: 'center', gap: 6 },
      ttsRecordTitle: { flex: 1, minWidth: 0, fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      ttsRecordMeta: { fontSize: 10.5, color: MUTED, marginTop: 2 },
      ttsAudio: { width: '100%', height: 30, marginTop: 6 },
      warnCard: { background: WARN_BG, borderColor: WARN_LINE, color: WARN_INK },
      voiceGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, marginTop: 6 },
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
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
      },
      settingsCardTitle: { fontSize: 'var(--rv-heading-size, 13px)', fontWeight: 600, margin: 0 },
      settingsCardDesc: { color: MUTED, fontSize: 'var(--rv-note-size, 11px)', lineHeight: 1.7, margin: '3px 0 0' },
      field: { display: 'grid', gap: 4, marginTop: 9 },
      fieldLabel: { fontSize: 'var(--rv-note-size, 11px)', color: MUTED },
      fieldHint: { fontSize: 'var(--rv-note-size, 11px)', color: MUTED, lineHeight: 1.6 },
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
        background: 'var(--dsw-alias-bg-overlay, rgba(255,255,255,0.9))',
        border: `2px dashed ${BRAND}`, borderRadius: 10,
      },
      dropTitle: { fontSize: 13, fontWeight: 600, color: BRAND },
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

    function Panel({ surface, sessionId = '' }) {
      const initialWorkspace = useMemo(() => readWorkspaceState(surface), [surface])
      const initialDraft = useMemo(() => synthesisDraft, [])
      const activeAttachment = useRef(null)
      const currentSession = useRef(sessionId)
      currentSession.current = sessionId
      const fileRef = useRef(null)
      const rootRef = useRef(null)
      const [recordings, setRecordings] = useState([])
      const [selectedId, setSelectedId] = useState(initialWorkspace?.selectedId || '')
      const [page, setPage] = useState(() => {
        const saved = initialWorkspace?.page
        return Object.hasOwn(pageNames, saved) ? saved : 'voice'
      })
      const [returnPage, setReturnPage] = useState(() => {
        const saved = initialWorkspace?.returnPage
        return taskPages.includes(saved) || saved === 'review' ? saved : 'voice'
      })
      const [modelTarget, setModelTarget] = useState({ tab: 'all' })
      const [review, setReview] = useState({})
      const [loaded, setLoaded] = useState(false)
      const [busy, setBusy] = useState(false)
      const [uploadProgress, setUploadProgress] = useState(0)
      const [status, setStatus] = useState('')
      const [error, setError] = useState('')
      const [layout, setLayout] = useState(surface === 'main' ? 'wide' : 'compact')
      const rail = layout !== 'compact'
      const wide = layout === 'wide'
      const [transcript, setTranscript] = useState(null)
      const transcriptRequest = useRef(0)
      const [transcriptStatus, setTranscriptStatus] = useState({ status: 'none' })
      const [transcribeTask, setTranscribeTask] = useState(null)
      const [speech, setSpeech] = useState(null)
      const [language, setLanguage] = useState('auto')
      const [engine, setEngine] = useState(() => {
        const saved = initialWorkspace?.engine
        return typeof saved === 'string' && saved && saved !== 'deepseek' ? saved : 'sensevoice'
      })
      const [engineBusy, setEngineBusy] = useState('')
      const [asrEngine, setAsrEngine] = useState(null)
      const [query, setQuery] = useState('')
      const [editingId, setEditingId] = useState('')
      const [draft, setDraft] = useState('')
      const [attachmentList, setAttachmentList] = useState(null)
      const sessionAudio = sessionId && attachmentList?.owner === sessionId ? attachmentList.items : []
      const [attachingId, setAttachingId] = useState('')
      const [seekRequest, setSeekRequest] = useState(null)
      const [activeMs, setActiveMs] = useState(0)
      const [speed, setSpeed] = useState(1)
      const [rootInfo, setRootInfo] = useState(null)
      const [settings, setSettings] = useState(null)
      const [settingsBusy, setSettingsBusy] = useState('')
      const [modelStorage, setModelStorage] = useState(null)
      const [modelBusy, setModelBusy] = useState('')
      const [pathEditing, setPathEditing] = useState(false)
      const [pathDraft, setPathDraft] = useState('')
      const [dropActive, setDropActive] = useState(false)
      const [ttsStatus, setTtsStatus] = useState(null)
      const [ttsHistory, setTtsHistory] = useState([])
      const { registry, refresh: refreshRegistry, error: registryError } = useEngineRegistry()
      const [ttsText, setTtsText] = useState(initialDraft.ttsText ?? '')
      const [ttsTitle, setTtsTitle] = useState(initialDraft.ttsTitle ?? '')
      const [ttsModelId, setTtsModelId] = useState(initialDraft.ttsModelId ?? '')
      const [ttsVoiceId, setTtsVoiceId] = useState(initialDraft.ttsVoiceId ?? '')
      const [ttsSpeed, setTtsSpeed] = useState(initialDraft.ttsSpeed ?? 1)
      const [creatorProvider, setCreatorProvider] = useState(initialDraft.creatorProvider ?? '')
      const [dialogue, setDialogue] = useState(initialDraft.dialogue ?? false)
      const [roles, setRoles] = useState(initialDraft.roles ?? {})
      const [gap, setGap] = useState(initialDraft.gap ?? 360)
      const creator = creatorProvider || 'v5turbo'
      const [catalogVersion, refreshCatalog] = useState(0)
      const creatorCatalog = useEngineCatalog(page === 'tts' && registry?.tts.some(row => row.id === creator) ? creator : '', catalogVersion)
      const confirmUpload = useUploadConfirmation(page, selectedId, engine, creator)
      useEffect(() => {
        if (!creatorCatalog) return
        const { engine: currentEngine, voices } = creatorCatalog
        setTtsModelId(previous => currentEngine?.models?.includes(previous) ? previous : currentEngine?.defaultModel || currentEngine?.models?.[0] || '')
        if (!ttsVoiceId) {
          setTtsVoiceId(creatorCatalog.readingPreset?.id || voices?.[0]?.id || '')
          if (creatorCatalog.readingPreset) setTtsSpeed(creatorCatalog.readingPreset.speed)
        }
      }, [creatorCatalog, ttsVoiceId])
      const [ttsSending, setTtsSending] = useState(false)
      const [ttsEngineBusy, setTtsEngineBusy] = useState('')
      const ttsStatusRequest = useRef(0)
      const dropDepth = useRef(0)
      const selected = useMemo(() => recordings.find((item) => item.id === selectedId) || null, [recordings, selectedId])

      const requestJson = useCallback(async (path, init) => request(path, init), [])

      const load = useCallback(async () => {
        setError('')
        try {
          const body = await requestJson('/recordings')
          // Older Host builds answered with a bare array; keep working until the app restarts.
          const next = Array.isArray(body) ? body : (Array.isArray(body?.recordings) ? body.recordings : [])
          setRecordings(next)
          setRootInfo(body?.root || null)
          setSelectedId((current) => {
            if (next.some((item) => item.id === current)) return current
            const saved = initialWorkspace?.selectedId
            if (saved && next.some((item) => item.id === saved)) return saved
            return ''
          })
        } catch (loadError) {
          setError(loadError?.message || String(loadError))
        } finally {
          setLoaded(true)
        }
      }, [initialWorkspace, requestJson])

      const loadSettings = useCallback(async () => {
        try {
          const body = await requestJson('/settings')
          setSettings(body)
        } catch (settingsError) {
          // The running Host may predate the settings routes; the panel still works
          // with the default location until DSH Desktop is restarted.
          setSettings({ unavailable: true, message: settingsError?.message || String(settingsError) })
        }
      }, [requestJson])

      const loadTranscript = useCallback(async () => {
        if (!selectedId) return
        const sequence = ++transcriptRequest.current
        try {
          const body = await requestJson(`/transcript?id=${encodeURIComponent(selectedId)}`)
          if (sequence !== transcriptRequest.current) return
          setTranscript(body?.transcript || null)
          setTranscriptStatus(body?.status || { status: 'none' })
          setTranscribeTask(body?.task || null)
        } catch (readError) {
          if (sequence === transcriptRequest.current) setError(readError?.message || String(readError))
        }
      }, [requestJson, selectedId])

      const loadSpeech = useCallback(async () => {
        try {
          const body = await requestJson('/speech')
          setSpeech(body)
        } catch {
          // A missing speech service is reported by the transcribe card instead.
        }
      }, [requestJson])

      const loadSessionAudio = useCallback(async () => {
        if (!sessionId || currentSession.current !== sessionId) return
        try {
          const body = await requestJson('/session-audio?sessionId=' + encodeURIComponent(sessionId))
          if (currentSession.current === sessionId) {
            setAttachmentList({ owner: sessionId, items: Array.isArray(body?.items) ? body.items : [] })
          }
        } catch {
          if (currentSession.current === sessionId) setAttachmentList(null)
        }
      }, [requestJson, sessionId])

      const loadTtsStatus = useCallback(async (refresh = false) => {
        const requestId = ++ttsStatusRequest.current
        try {
          const body = refresh
            ? await requestJson('/tts/check', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{}',
              })
            : await requestJson('/tts')
          if (requestId === ttsStatusRequest.current) {
            setTtsStatus(body)
            refreshRegistry()
          }
          return Boolean(body?.engine?.available)
        } catch (readError) {
          if (requestId === ttsStatusRequest.current) {
            setTtsStatus((current) => ({
              ...current,
              engine: { ...current?.engine, available: false, label: '状态读取失败', message: readError?.message || String(readError) },
            }))
          }
          return false
        }
      }, [refreshRegistry, requestJson])

      const loadTtsHistory = useCallback(async () => {
        try {
          const body = await requestJson('/tts/history')
          setTtsHistory(Array.isArray(body?.records) ? body.records : [])
        } catch (readError) {
          setError(readError?.message || String(readError))
        }
      }, [requestJson])

      useEffect(() => { void load(); void loadSettings() }, [load, loadSettings])
      useEffect(() => { void loadSpeech() }, [loadSpeech])
      useEffect(() => {
        setAttachmentList(null)
        if (sessionId && page === 'recordings') void loadSessionAudio()
      }, [loadSessionAudio, page, sessionId])
      useEffect(() => () => { activeAttachment.current?.abort() }, [sessionId])
      useEffect(() => {
        if (page === 'tts') void loadTtsHistory()
      }, [loadTtsHistory, page])

      // The workbench keeps the selected page and recording when the host
      // remounts the pane (for example after switching sidebar tabs).
      useEffect(() => {
        if (page === 'settings') return
        writeWorkspaceState(surface, { page, selectedId, engine, returnPage: page === 'models' ? returnPage : undefined })
      }, [surface, engine, page, selectedId, returnPage])
      // Keep unpublished text only in memory when DSH replaces a pane.
      useEffect(() => {
        synthesisDraft = { ttsText, ttsTitle, ttsModelId, ttsVoiceId, ttsSpeed, creatorProvider, dialogue, roles, gap }
      }, [ttsText, ttsTitle, ttsModelId, ttsVoiceId, ttsSpeed, creatorProvider, dialogue, roles, gap])

      useEffect(() => {
        const element = rootRef.current
        if (surface !== 'main' || !element || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver((entries) => {
          const measured = entries[0]?.contentRect?.width
          if (measured > 0) setLayout(measured >= 900 ? 'wide' : measured >= 660 ? 'rail' : 'compact')
        })
        observer.observe(element)
        return () => observer.disconnect()
      }, [surface])

      useEffect(() => {
        if (page !== 'review' || !loaded) return
        if (!selectedId || !recordings.some((item) => item.id === selectedId)) setPage('recordings')
      }, [loaded, page, recordings, selectedId])

      useEffect(() => {
        const speeds = creatorCatalog?.engine?.speeds
        if (speeds?.length && !speeds.includes(ttsSpeed)) setTtsSpeed(speeds.includes(1) ? 1 : speeds[0])
      }, [ttsSpeed, creatorCatalog])

      useEffect(() => {
        if (!ttsHistory.some((record) => record.status === 'running')) return undefined
        const timer = setInterval(() => { void loadTtsHistory() }, 900)
        return () => clearInterval(timer)
      }, [ttsHistory, loadTtsHistory])

      // Coming back to the tab should show recordings imported meanwhile —
      // previously the list only refreshed when the panel remounted.
      useEffect(() => {
        const refresh = () => {
          if (document.hidden) return
          void load()
          void loadSettings()
          if (page === 'tts') void loadTtsHistory()
          refreshRegistry()
          if (page === 'review') void loadTranscript()
        }
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [load, loadSettings, loadTranscript, loadTtsHistory, page, refreshRegistry])

      useEffect(() => {
        if (!status) return undefined
        const timer = setTimeout(() => setStatus(''), 4200)
        return () => clearTimeout(timer)
      }, [status])

      useEffect(() => {
        ++transcriptRequest.current
        setTranscript(null)
        setTranscriptStatus({ status: 'none' })
        setTranscribeTask(null)
        setEditingId('')
        setQuery('')
        setActiveMs(0)
        setSeekRequest(null)
        if (selectedId) void loadTranscript()
      }, [selectedId, rootInfo?.path, loadTranscript])

      useEffect(() => {
        if (!selectedId) return undefined
        const active = transcript?.status === 'running'
          || transcriptStatus?.status === 'running'
          || (transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase))
        if (!active) return undefined
        const timer = setInterval(() => { void loadTranscript() }, 900)
        return () => clearInterval(timer)
      }, [selectedId, transcript?.status, transcriptStatus?.status, transcribeTask, loadTranscript])

      useEffect(() => {
        const active = transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase)
        const phase = transcribeTask?.phase || providerOf(speech)?.preparation?.phase
        if (!active && (!phase || !['preparing', 'downloading', 'checking', 'loading', 'waking', 'cancelling'].includes(phase))) return undefined
        const timer = setInterval(() => { void loadSpeech() }, 900)
        return () => clearInterval(timer)
      }, [transcribeTask, speech, loadSpeech])

      const importFile = useCallback(async (file) => {
        if (!file) return
        if (file.size > MAX_IMPORT_BYTES) {
          setError(TOO_LARGE_MESSAGE)
          return
        }
        setBusy(true)
        setError('')
        setUploadProgress(0)
        try {
          setStatus('正在解码并重采样到 16 kHz…')
          const wav = await fileToCanonicalWav(file)
          setStatus('正在上传…')
          const meta = await uploadWav(file.name, wav, (ratio) => {
            setUploadProgress(ratio)
            setStatus(`正在上传 ${Math.round(ratio * 100)}%`)
          })
          setStatus(`已导入「${meta.title}」`)
          await load()
          setSelectedId(meta.id)
          setPage('review')
        } catch (importError) {
          setError(importError?.message || String(importError))
          setStatus('')
        } finally {
          setBusy(false)
          setUploadProgress(0)
        }
      }, [load])

      const onPick = useCallback((event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        void importFile(file)
      }, [importFile])

      const importSessionAudio = useCallback(async (item) => {
        if (!item || !sessionId || currentSession.current !== sessionId) return
        const controller = new AbortController()
        activeAttachment.current = controller
        const { signal } = controller
        setAttachingId(item.attachmentId)
        setBusy(true)
        setError('')
        setUploadProgress(0)
        try {
          if (Number(item.bytes) > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
          setStatus(`正在读取会话附件「${item.name}」…`)
          const response = await fetch(`/api/audio-workbench/session-audio/file?sessionId=${encodeURIComponent(sessionId)}&attachmentId=${encodeURIComponent(item.attachmentId)}`, {
            credentials: 'same-origin', signal,
          })
          if (!response.ok) throw new Error(`附件读取失败（${response.status}）`)
          const blob = await response.blob()
          setStatus('正在解码并重采样到 16 kHz…')
          const wav = await fileToCanonicalWav(new File([blob], item.name || 'attachment.wav', { type: blob.type || 'application/octet-stream' }))
          signal.throwIfAborted()
          const meta = await uploadWav(item.name || '会话附件', wav, (ratio) => {
            setUploadProgress(ratio)
            setStatus(`正在导入会话附件 ${Math.round(ratio * 100)}%`)
          }, { sessionId, attachmentId: item.attachmentId, signal })
          signal.throwIfAborted()
          setStatus(`已从会话附件导入「${meta.title}」`)
          await load()
          setSelectedId(meta.id)
          setPage('review')
          await loadSessionAudio()
        } catch (attachError) {
          if (signal.aborted) { setStatus(''); return }
          setError(attachError?.message || String(attachError))
          setStatus('')
        } finally {
          if (activeAttachment.current === controller) activeAttachment.current = null
          setBusy(false)
          setAttachingId('')
          setUploadProgress(0)
        }
      }, [load, loadSessionAudio, sessionId])

      const startTranscribe = useCallback(async () => {
        if (!selectedId) return
        setError('')
        try {
          if (engine === 'deepseek' && !await confirmUpload('asr')) return
          const body = await requestJson('/transcribe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: selectedId, language: engine === 'deepseek' ? 'auto' : language, engine }),
          })
          setTranscribeTask(body?.task || { phase: 'preparing', progress: 0 })
          setTranscriptStatus({ status: 'running' })
          void loadSpeech()
        } catch (startError) {
          setError(startError?.message || String(startError))
          void loadSpeech()
        }
      }, [confirmUpload, engine, language, loadSpeech, requestJson, selectedId])

      // External FunASR engines load a GB-scale model on first use. Loading it
      // explicitly keeps the first transcription from looking stuck, and the
      // same endpoint tells the user whether Python/FunASR are even installed.
      const loadAsrEngine = useCallback(async () => {
        if (!['paraformer', 'nano', 'zipformer', 'qwen3-asr'].includes(engine)) return
        setError('')
        setEngineBusy(engine)
        try {
          await requestJson('/asr/warmup', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ engine }),
          })
        } catch (warmError) {
          setError(warmError?.message || String(warmError))
        } finally {
          setEngineBusy('')
          void loadSpeech()
        }
      }, [engine, loadSpeech, requestJson])

      const checkAsrEngine = useCallback(async () => {
        setError('')
        setEngineBusy('check')
        try {
          await requestJson('/asr/check', { method: 'POST' })
        } catch (checkError) {
          setError(checkError?.message || String(checkError))
        } finally {
          setEngineBusy('')
          void loadSpeech()
        }
      }, [loadSpeech, requestJson])

      // Model availability and the storage migration UI use the same ASR status.
      const loadAsrStatus = useCallback(async (force = false) => {
        try {
          const body = await requestJson(`/asr${force ? '/check' : ''}`, {
            method: force ? 'POST' : undefined,
          })
          setAsrEngine(body || null)
        } catch (statusError) {
          setAsrEngine({ unavailable: true, message: statusError?.message || String(statusError) })
        }
      }, [requestJson])

      // Model storage: where FunASR keeps its downloaded weights, plus the
      // migration that moves the models that are already on disk.
      const loadModelStorage = useCallback(async () => {
        try {
          const body = await requestJson('/asr/models')
          setModelStorage(body || null)
        } catch (storageError) {
          setModelStorage({ unavailable: true, message: storageError?.message || String(storageError) })
        }
      }, [requestJson])

      const applyModelDir = useCallback(async (modelDir, migrate = false) => {
        setModelBusy(migrate ? 'migrate' : 'save')
        setError('')
        try {
          const body = await requestJson('/asr/models', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ modelDir, migrate }),
          })
          setModelStorage(body || null)
          const movedCount = (body?.moved || []).reduce((sum, item) => sum + (item.moved?.length || 0), 0)
          setStatus(migrate
            ? (movedCount > 0 ? `已迁移 ${movedCount} 个模型目录项` : '模型目录已更新，没有需要迁移的模型')
            : '模型目录已更新')
          void loadAsrStatus(true)
        } catch (saveError) {
          setError(saveError?.message || String(saveError))
        } finally {
          setModelBusy('')
        }
      }, [loadAsrStatus, requestJson])

      const migrateModels = useCallback(async (from) => {
        setModelBusy('migrate')
        setError('')
        try {
          const body = await requestJson('/asr/models', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ modelDir: modelStorage?.modelDir || '', migrate: true, from }),
          })
          setModelStorage(body || null)
          const movedCount = (body?.moved || []).reduce((sum, item) => sum + (item.moved?.length || 0), 0)
          setStatus(movedCount > 0 ? `已迁移 ${movedCount} 个模型目录项` : '没有需要迁移的模型')
          void loadAsrStatus(true)
        } catch (migrateError) {
          setError(migrateError?.message || String(migrateError))
        } finally {
          setModelBusy('')
        }
      }, [loadAsrStatus, modelStorage?.modelDir, requestJson])

      const pickModelDir = useCallback(async (migrate = false) => {
        setModelBusy('pick')
        setError('')
        try {
          const picked = await requestJson('/settings/picker', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          if (picked?.path) await applyModelDir(picked.path, migrate)
        } catch (pickError) {
          const message = pickError?.message || String(pickError)
          if (message.includes('系统目录选择')) setError('当前环境没有系统目录选择框，请在下方手动输入模型目录。')
          else setError(message)
        } finally {
          setModelBusy('')
        }
      }, [applyModelDir, requestJson])

      useEffect(() => {
        if (page === 'settings' || page === 'models') void loadAsrStatus()
        if (page === 'settings') void loadModelStorage()
      }, [page, loadAsrStatus, loadModelStorage])

      const cancelTranscribe = useCallback(async () => {
        if (!selectedId) return
        try {
          await requestJson('/transcribe/cancel', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: selectedId }),
          })
        } catch (cancelError) {
          setError(cancelError?.message || String(cancelError))
        }
      }, [requestJson, selectedId])

      const saveSegment = useCallback(async (segment) => {
        if (!transcript) return
        try {
          const body = await requestJson('/segment', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              recordingId: transcript.recordingId, segmentId: segment.id,
              text: draft, expectedRevision: Number(transcript.revision || 1),
            }),
          })
          setTranscript(body?.transcript || transcript)
          setEditingId('')
          setDraft('')
        } catch (saveError) {
          setError(saveError?.message || String(saveError))
        }
      }, [draft, requestJson, transcript])

      const deleteRecording = useCallback(async (recording) => {
        const target = recording || selected
        if (!target) return
        if (!window.confirm(`从当前录音库删除「${target.title}」及其转写与关联资料？`)) return
        try {
          await requestJson('/recordings/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: target.id }),
          })
          if (target.id === selectedId) setTranscript(null)
          await load()
        } catch (deleteError) {
          setError(deleteError?.message || String(deleteError))
        }
      }, [load, requestJson, selected, selectedId])

      const seekTo = useCallback((ms) => {
        setSeekRequest({ seconds: Math.max(0, ms / 1000), nonce: Date.now(), recordingId: selectedId })
      }, [selectedId])

      const applyDirectory = useCallback(async (dataDir) => {
        setSettingsBusy('save')
        setError('')
        try {
          const body = await requestJson('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ dataDir }),
          })
          setSettings(body)
          setPathEditing(false)
          setPathDraft(body?.effective?.path || '')
          setStatus('资料库目录已更新')
          await load()
          await loadTtsHistory()
        } catch (saveError) {
          setError(saveError?.message || String(saveError))
        } finally {
          setSettingsBusy('')
        }
      }, [load, loadTtsHistory, requestJson])

      const chooseDirectory = useCallback(async () => {
        setSettingsBusy('pick')
        setError('')
        try {
          const picked = await requestJson('/settings/picker', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          if (picked?.path) await applyDirectory(picked.path)
        } catch (pickError) {
          const message = pickError?.message || String(pickError)
          if (message.includes('系统目录选择')) setPathEditing(true)
          else setError(message)
        } finally {
          setSettingsBusy('')
        }
      }, [applyDirectory, requestJson])

      function navigate(next, target) {
        if (next === page) return
        setError('')
        if (next === 'settings' || next === 'models') {
          if (page !== 'settings' && page !== 'models') setReturnPage(page)
          if (next === 'models') setModelTarget(target || { tab: 'all' })
          else {
            setPathDraft(settings?.effective?.path || '')
            setPathEditing(false)
            void loadSettings()
          }
        }
        setPage(next)
      }
      const openModels = (tab, id, edit = false) => navigate('models', { tab, id, edit })

      const openRecording = useCallback((recording, tab = 'transcript') => {
        if (!recording) return
        setReview({ recordingId: recording.id, sessionId, tab })
        setSelectedId(recording.id)
        setPage('review')
        setError('')
      }, [sessionId])

      const openTtsWithSegment = useCallback((segment) => {
        if (!segment) return
        setDialogue(false)
        setTtsText(displayText(segment))
        setTtsTitle(selected ? `${selected.title} · ${formatClock(segment.startMs / 1000)}` : '')
        setPage('tts')
        setError('')
      }, [selected])

      const checkEngine = useCallback(async () => {
        setTtsEngineBusy('check')
        setError('')
        setStatus('')
        try {
          const ok = await loadTtsStatus(true)
          refreshCatalog(n => n + 1)
          setStatus(ok ? '文本合成引擎已就绪' : '文本合成引擎暂不可用，请查看检测结果')
        } finally {
          setTtsEngineBusy('')
        }
      }, [loadTtsStatus])

      const saveTtsConfig = useCallback(async (input) => {
        ++ttsStatusRequest.current
        setTtsEngineBusy(input.reset ? 'reset' : 'save')
        setError('')
        setStatus('')
        try {
          const body = await requestJson('/tts/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input),
          })
          ++ttsStatusRequest.current
          setTtsStatus(body)
          refreshRegistry()
          refreshCatalog(n => n + 1)
          if (creator === 'configured') {
            setTtsModelId('')
            setTtsVoiceId('')
            setRoles({})
          }
          const message = body?.engine?.values?.skipProbe ? '配置已保存，已跳过连接检测'
            : body?.engine?.available ? '配置已保存，文本合成引擎已就绪' : '配置已保存，请查看检测结果'
          setStatus(input.reset ? '已清除文本合成引擎配置' : message)
          return true
        } catch (saveError) {
          setError(saveError?.message || String(saveError))
          return false
        } finally {
          setTtsEngineBusy('')
        }
      }, [creator, refreshRegistry, requestJson])

      const synthesizeTts = useCallback(async (lines) => {
        if (!ttsText.trim()) return
        setTtsSending(true)
        setError('')
        try {
          if (creator === 'deepseek' && !await confirmUpload('tts')) return
          const body = await requestJson('/tts/synthesize', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              provider: creator,
              ...(lines ? { lines, gapMs: gap } : {}),
              title: ttsTitle,
              text: ttsText,
              modelId: ttsModelId,
              voiceId: ttsVoiceId,
              speed: ttsSpeed,
            }),
          })
          if (body?.record) {
            setTtsHistory((current) => [body.record, ...current.filter((item) => item.id !== body.record.id)])
          }
          await loadTtsHistory()
        } catch (synthesisError) {
          setError(synthesisError?.message || String(synthesisError))
        } finally {
          setTtsSending(false)
        }
      }, [confirmUpload, creator, gap, loadTtsHistory, requestJson, ttsModelId, ttsSpeed, ttsText, ttsTitle, ttsVoiceId])

      const cancelTts = useCallback(async (record) => {
        if (!record) return
        try {
          await requestJson('/tts/cancel', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: record.id }),
          })
          await loadTtsHistory()
        } catch (cancelError) {
          setError(cancelError?.message || String(cancelError))
        }
      }, [loadTtsHistory, requestJson])

      const deleteTts = useCallback(async (record) => {
        if (!record) return
        if (!window.confirm(`删除「${record.title}」及其合成音频？`)) return
        try {
          await requestJson('/tts/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: record.id }),
          })
          setTtsHistory((current) => current.filter((item) => item.id !== record.id))
          await loadTtsHistory()
        } catch (deleteError) {
          setError(deleteError?.message || String(deleteError))
        }
      }, [loadTtsHistory, requestJson])

      const reuseTts = useCallback((record) => {
        if (!record) return
        setTtsText(record.text || '')
        setTtsTitle(record.title || '')
        setCreatorProvider(record.providerId || 'configured')
        setDialogue(Boolean(record.lines?.length))
        setRoles(Object.fromEntries((record.lines || []).map(line => [line.role, line.voiceId])))
        setGap(record.params?.gapMs ?? 360)
        setTtsModelId(record.modelId || '')
        setTtsVoiceId(record.voiceId || '')
        setTtsSpeed(Number(record.params?.speed) || 1)
        setPage('tts')
        setError('')
      }, [])

      const onDragEnter = useCallback((event) => {
        if (page !== 'recordings' || !hasFiles(event)) return
        event.preventDefault()
        dropDepth.current += 1
        setDropActive(true)
      }, [page])

      const onDragOver = useCallback((event) => {
        if (page !== 'recordings' || !hasFiles(event)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }, [page])

      const onDragLeave = useCallback(() => {
        dropDepth.current = Math.max(0, dropDepth.current - 1)
        if (dropDepth.current === 0) setDropActive(false)
      }, [])

      const onDrop = useCallback((event) => {
        if (page !== 'recordings' || !event.dataTransfer?.files?.length) return
        event.preventDefault()
        dropDepth.current = 0
        setDropActive(false)
        void importFile(event.dataTransfer.files[0])
      }, [importFile, page])

      const provider = providerOf(speech)
      const engines = forUse(registry?.asr, 'transcribe').map(item => {
        const status = speech?.engines?.find(row => row.id === item.id)
        return { ...status, ...item, builtin: item.id === 'sensevoice', available: Boolean(status?.available) }
      })
      useEffect(() => {
        if (registry && !forUse(registry.asr, 'transcribe').some(row => row.id === engine)) setEngine('sensevoice')
      }, [registry, engine])
      const selectedEngine = engines.find((item) => item.id === engine)
      const engineReady = selectedEngine?.builtin ? Boolean(provider) : Boolean(selectedEngine?.available)
      const asrStatus = speech?.asr || null
      const preparing = provider?.preparation?.phase
      const activeTask = transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase)
      const progress = activeTask ? Number(transcribeTask.progress || 0) : 0
      const segmentList = transcript?.segments || []
      const filteredSegments = useMemo(() => {
        const needle = query.trim().toLowerCase()
        if (!needle) return segmentList
        return segmentList.filter((segment) => displayText(segment).toLowerCase().includes(needle))
      }, [query, segmentList])
      const activeSegmentId = useMemo(() => {
        let current = ''
        for (const segment of segmentList) {
          if (activeMs >= segment.startMs) current = segment.id
        }
        return current
      }, [activeMs, segmentList])

      return h('div', {
        ref: rootRef,
        'data-realvoice': surface, 'data-layout': rail ? 'rail' : 'compact',
        style: { ...styles.root, flexDirection: rail ? 'row' : 'column',
          ...(rail ? { '--rv-card-padding': '16px 18px', '--rv-heading-size': '15px', '--rv-note-size': '12px' } : {}) },
        onPlayCapture: event => {
          if (event.target?.tagName === 'AUDIO') voiceRuntime.suspend()
        },
        onDragEnter, onDragOver, onDragLeave, onDrop,
      },
        rail ? h(WorkspaceNav, { page, rail, onNavigate: navigate }) : null,
        h('div', { style: { ...styles.workspaceContent, ...(rail ? { padding: '0 12px' } : {}) } },
          h(WorkspaceHeader, {
            page, rail, busy, uploadProgress, onNavigate: navigate,
            onBack: () => navigate(page === 'review' ? 'recordings' : returnPage),
            onImport: () => fileRef.current?.click(),
          }),
          !rail ? h(WorkspaceNav, { page, onNavigate: navigate }) : null,
          h('input', {
            ref: fileRef, type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac',
            style: { display: 'none' }, onChange: onPick,
          }),
          busy && uploadProgress > 0
            ? h('div', { style: styles.progressTrack }, h('div', { style: { ...styles.progressFill, width: `${Math.round(uploadProgress * 100)}%` } }))
            : null,
          error
            ? h('div', { style: styles.banner, role: 'alert' },
                h('span', { style: styles.bannerText }, error),
                h('button', { type: 'button', style: styles.bannerClose, title: '关闭提示', onClick: () => setError('') }, '×'),
              )
            : null,
          registryError ? h('div', { style: styles.banner, role: 'alert' },
            h('span', { style: styles.bannerText }, registryError),
            h('button', { type: 'button', style: styles.button, onClick: refreshRegistry }, '重新检测'),
          ) : null,
          status ? h('div', { style: styles.statusLine }, status) : null,
          renderPage(),
          dropActive && page === 'recordings'
            ? h('div', { style: styles.dropOverlay },
                h('div', { style: styles.dropTitle }, '松开以导入'),
                h('div', { style: styles.dropText }, '会自动转成 16 kHz 单声道 WAV'),
              )
            : null,
        ),
      )

      function renderPage() {
        if (page === 'settings') return h(SettingsPane, {
          settings,
          busy: settingsBusy,
          pathEditing,
          pathDraft,
          setPathDraft,
          setPathEditing,
          onPick: () => void chooseDirectory(),
          onSave: value => void applyDirectory(value),
          onReset: () => void applyDirectory(''),
          modelStorage,
          modelBusy,
          onPickModelDir: (migrate) => void pickModelDir(migrate),
          onSaveModelDir: (value, migrate) => void applyModelDir(value, migrate),
          onMigrateModels: (from) => void migrateModels(from),
          onRefreshModels: () => void loadModelStorage(),
          asrStatus: asrEngine,
        })
        if (page === 'models') return h(EngineManagement, {
          target: modelTarget, wide, registry, ttsStatus, onLoadTts: loadTtsStatus,
          ttsBusy: ttsEngineBusy,
          onSaveTts: saveTtsConfig,
          onCheckTts: () => void checkEngine(),
          asrStatus: asrEngine,
          onAsrSaved: loadSpeech,
          onEnginesChanged: () => { refreshRegistry(); refreshCatalog(n => n + 1); void loadAsrStatus(true); void loadSpeech() },
        })
        if (page === 'voice') return h(VoicePage, { sessionId, registry, wide, onManage: openModels, onVoices: () => setPage('voices'),
          onRefresh: () => { refreshRegistry(); void loadSpeech() } })
        if (page === 'recordings') return h(RecordingsPage, {
          recordings,
          loaded,
          rootInfo,
          sessionAudio,
          attachingId,
          busy,
          onOpen: openRecording,
          onDelete: (recording) => void deleteRecording(recording),
          onRefresh: () => { void load(); void loadSettings(); void loadSessionAudio() },
          onImport: () => fileRef.current?.click(),
          onImportAttachment: (item) => void importSessionAudio(item),
        })
        if (page === 'tts') return h(TtsPage, {
          registry, status: creatorCatalog, onManage: () => openModels('tts', creator),
          creator, dialogue, setDialogue, roles, setRoles, gap, setGap,
          onUseConversationVoice: async () => {
            try {
              const { settings: chosen } = await voiceRuntime.for().profile()
              if (!chosen.provider) throw new Error(followUnavailable)
              const catalog = await requestJson(`/tts?provider=${chosen.provider}`)
              if (!catalog.engine?.available) throw new Error(catalog.engine?.message || '对话音色暂不可用。')
              const target = chosen.voiceId || catalog.voices?.[0]?.id
              if (!target || !catalog.voices.some(v => v.id === target)) throw new Error('对话音色已失效，请在「语音交互」中重选。')
              if (chosen.modelId && !catalog.engine.models?.includes(chosen.modelId)) throw new Error('对话模型已失效，请在「语音交互」中重选。')
              setCreatorProvider(chosen.provider)
              setTtsVoiceId(target)
              setTtsModelId(chosen.modelId || catalog.engine.defaultModel || catalog.engine.models?.[0] || '')
              setTtsSpeed(chosen.provider === 'deepseek' ? 1 : chosen.speed)
              setDialogue(false)
              setError('')
            } catch (err) { setError(err.message) }
          },
          onCreator: next => {
            setCreatorProvider(next)
            setTtsVoiceId('')
            setTtsModelId('')
            setTtsSpeed(1)
            setRoles({})
          },
          onRefreshCatalog: () => { refreshRegistry(); refreshCatalog(n => n + 1) },
          history: ttsHistory,
          text: ttsText,
          setText: setTtsText,
          title: ttsTitle,
          setTitle: setTtsTitle,
          modelId: ttsModelId,
          setModelId: setTtsModelId,
          voiceId: ttsVoiceId,
          setVoiceId: setTtsVoiceId,
          speed: ttsSpeed,
          setSpeed: setTtsSpeed,
          sending: ttsSending,
          wide,
          onSynthesize: lines => void synthesizeTts(lines),
          onCancel: (record) => void cancelTts(record),
          onDelete: (record) => void deleteTts(record),
          onReuse: reuseTts,
          onCheck: () => void checkEngine(),
          onConfigure: () => openModels('tts', 'configured', true),
          onOpenVoices: () => setPage('voices'),
          checking: Boolean(ttsEngineBusy),
        })
        if (page === 'voices') return h(VoicesPage, {
          recordings, selectedId, onImport: () => setPage('recordings'),
          registry, onRefresh: refreshRegistry, onManage: id => openModels('tts', id),
          onUse: (provider, id) => {
            setCreatorProvider(provider)
            setTtsVoiceId(id)
            setTtsModelId('')
            setTtsSpeed(1)
            setDialogue(false)
            setRoles({})
            setPage('tts')
          },
        })
        if (page === 'review') return h('div', { style: styles.body },
          selected
            ? h('div', { style: styles.review },
                h('div', { style: styles.reviewBar },
                  h('select', {
                    style: { ...styles.select, flex: 1, minWidth: 0 },
                    value: selectedId, 'aria-label': '切换录音',
                    onChange: (event) => setSelectedId(event.target.value),
                  }, recordings.map((recording) => h('option', { key: recording.id, value: recording.id }, recording.title))),
                  h('button', {
                    type: 'button', style: styles.iconButton, title: '刷新当前录音',
                    onClick: () => void loadTranscript(),
                  }, iconRefresh),
                ),
                h(Player, {
                  key: selected.id,
                  recording: selected,
                  seekRequest, onSeekHandled: setSeekRequest,
                  speed,
                  onSpeedChange: setSpeed,
                  onProgress: setActiveMs,
                }),
                h(ReviewPane, {
                  key: JSON.stringify([sessionId, selectedId]),
                  review: review.recordingId === selectedId && review.sessionId === sessionId ? review : {},
                  onReview: patch => setReview(current => ({
                    ...(current.recordingId === selectedId && current.sessionId === sessionId ? current : {}),
                    recordingId: selectedId, sessionId, ...patch,
                  })),
                  onConfigureAnalysis: () => openModels('understanding'),
                  transcript, transcriptStatus, transcribeTask, speech, provider, preparing,
                  activeTask, progress, query, setQuery, language, setLanguage,
                  engine, setEngine, engines, selectedEngine, engineReady, asrStatus,
                  engineBusy, loadAsrEngine, loadSpeech, checkAsrEngine, onConfigureEngine: () => openModels('asr', engine),
                  startTranscribe, cancelTranscribe, activeSegmentId, seekTo, filteredSegments,
                  editingId, setEditingId, draft, setDraft, saveSegment,
                  recordingId: selected.id, onSendToTts: openTtsWithSegment,
                  activeMs, durationMs: selected.durationMs, sessionId,
                }),
              )
            : h('div', { style: styles.emptyState },
                h('div', { style: styles.emptyIcon }, '🎙'),
                h('div', { style: styles.emptyTitle }, loaded ? '录音不存在' : '正在读取…'),
                h('div', { style: styles.emptyText }, '这条录音可能已被移动或删除。'),
                h('div', { style: { marginTop: 10 } },
                  h('button', {
                    type: 'button', style: styles.button,
                    onClick: () => setPage('recordings'),
                  }, '返回录音列表'),
                ),
              ),
        )
        return null
      }
    }

    // ---------------------------------------------------------------------
    // Workspace pages

    const pageNames = {
      voice: '语音交互', recordings: '录音与分析', tts: '语音合成', voices: '音色库',
      models: '模型管理', settings: '设置', review: '回听与校对',
    }
    const taskPages = ['voice', 'recordings', 'tts', 'voices']
    const navIcons = {
      recordings: 'M3 5h6l2 3h10v11H3zM7 12v3m3-4v5m3-4v3m3-2v1',
      tts: 'M3 5h11M3 10h8M3 15h5M13 10l8 5-8 5z',
      voices: 'M8 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c0-7 12-7 12 0M16 10v4m3-7v10m3-7v4',
      models: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
    }

    function navIcon(id) {
      if (id === 'settings') return iconGear
      if (id === 'voice') return voiceIcon('wave', 17)
      return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: navIcons[id] }))
    }

    function WorkspaceNav({ page, rail, onNavigate }) {
      const item = id => {
        const active = id === (page === 'review' ? 'recordings' : page)
        return h('button', {
          key: id, type: 'button', 'aria-current': active ? 'page' : undefined,
          style: { ...(rail ? styles.railItem : styles.workspaceTab), ...(active ? styles.workspaceTabActive : {}) },
          onClick: () => onNavigate(id),
        }, rail ? navIcon(id) : null, pageNames[id])
      }
      return h('nav', { style: rail ? styles.workspaceRail : styles.workspaceNav, 'aria-label': 'RealVoice · 真声' },
        rail ? h('div', { style: styles.wordmark },
          h('span', { style: { display: 'flex', color: LINK } }, voiceIcon('wave', 22)), 'RealVoice') : null,
        taskPages.map(item),
        rail ? h(React.Fragment, null,
          h('div', { style: { borderTop: '1px solid ' + LINE_STRONG, margin: '9px 8px' } }),
          item('models'), h('div', { style: styles.spacer }), item('settings'),
        ) : null,
      )
    }

    function WorkspaceHeader({ page, rail, onNavigate, onBack, onImport, busy, uploadProgress }) {
      const shortcut = id => h('button', {
        type: 'button', style: { ...styles.iconButton, ...(id === page ? styles.workspaceTabActive : {}) },
        title: pageNames[id], 'aria-label': pageNames[id], 'aria-current': id === page ? 'page' : undefined,
        onClick: () => onNavigate(id),
      }, navIcon(id))
      return h('div', { style: { ...styles.header, ...(rail ? { minHeight: 60 } : {}) } },
        h('div', { style: styles.heading },
          ['review', 'models', 'settings'].includes(page) ? h('button', {
            type: 'button', style: styles.iconButton, title: '返回', 'aria-label': '返回', onClick: onBack,
          }, '←') : null,
          h('h2', { style: { ...styles.title, fontSize: rail ? 18 : 13 } }, pageNames[page]),
        ),
        h('div', { style: styles.headerActions },
          page === 'recordings' ? h('button', {
            type: 'button', style: { ...styles.importButton, ...(busy ? styles.disabled : {}) },
            disabled: busy, onClick: onImport,
          }, busy ? (uploadProgress ? `上传 ${Math.round(uploadProgress * 100)}%` : '处理中…') : '导入录音') : null,
          !rail ? shortcut('models') : null,
          !rail ? shortcut('settings') : null,
        ),
      )
    }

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

    function useEngineRegistry() {
      const [registry, setRegistry] = useState(null)
      const [error, setError] = useState('')
      const [version, bump] = useState(0)
      const refresh = useCallback(() => bump(n => n + 1), [])
      useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        request('/voice/engines', { signal }).then(data => {
          if (signal.aborted) return
          if (!Array.isArray(data?.tts) || !Array.isArray(data?.asr)) throw new Error('请重启 DSH 以加载新版插件。')
          setRegistry(data)
          setError('')
        }).catch(err => {
          if (!signal.aborted) setError('无法读取语音引擎。' + err.message)
        })
        return () => controller.abort()
      }, [version])
      return { registry, error, refresh }
    }

    const cloudTransfers = {
      asr: { flag: 'allowDeepSeekAsr', content: '音频', tab: '语音识别', purpose: '发送音频给 DeepSeek 进行语音识别' },
      tts: { flag: 'allowDeepSeekTts', content: '文字', tab: '语音合成', purpose: '发送文字给 DeepSeek 合成语音' },
    }

    // Called only by a user action, never by engine discovery or automatic playback.
    async function confirmCloudUse(id, types, current, signal) {
      const path = voicePath('profile', id)
      const data = current || await request(path, { signal })
      if (signal?.aborted || document.hidden) return null
      for (const type of types) {
        const service = data.cloud?.[type]
        if (!service?.available) throw new Error(service?.reason || 'DSH 的 DeepSeek 语音服务暂不可用。')
      }
      const patch = {}
      for (const type of types) {
        const { flag, content, purpose } = cloudTransfers[type]
        if (data.settings[flag]) continue
        const message = `允许真声${purpose}吗？此操作可能产生费用。\n\n此选择适用于语音对话、工作台和会话工具。以后使用此服务发送${content}时不再询问，可在「设置 → 隐私与授权」撤回。`
        if (!window.confirm(message)) return null
        patch[flag] = true
      }
      if (!Object.keys(patch).length) return data
      if (signal?.aborted || document.hidden) return null
      // Commit both decisions together only after all required prompts were accepted.
      return request(path, jsonPost({ revision: data.settings.revision, ...patch }, signal))
    }

    function useUploadConfirmation(page, recordingId, engine, creator) {
      const pending = useRef(null)
      useEffect(() => () => pending.current?.abort(), [page, recordingId, engine, creator])
      return useCallback(async type => {
        if (pending.current) return false
        const controller = new AbortController()
        pending.current = controller
        try {
          const data = await confirmCloudUse(null, [type], null, controller.signal)
          return Boolean(data && !controller.signal.aborted && !document.hidden)
        } catch (err) {
          if (controller.signal.aborted) return false
          throw err
        } finally { pending.current = null }
      }, [])
    }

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

    function suggestActor(voices, text, index) {
      // Several Windows voices produce empty audio for unsupported scripts.
      // Only suggest an initial voice. Explicit actor choices are never changed.
      const lang = /[\u3040-\u30ff]/.test(text) ? 'ja' : /[\uac00-\ud7a3]/.test(text) ? 'ko'
        : /\p{Script=Han}/u.test(text) ? 'zh' : /[A-Za-z]{2}/.test(text) ? 'en' : ''
      const matches = lang ? voices.filter(v => v.language?.toLowerCase().split(/[-_]/)[0] === lang) : []
      const pool = matches.length ? matches : voices
      return pool.length ? pool[index % pool.length].id : ''
    }

    function VoiceMark({ level, listening }) {
      return h('svg', {
        viewBox: '0 0 54 46', width: 52, height: 44, 'aria-hidden': true,
        style: { color: LINK, flex: 'none' },
      },
        h('circle', { cx: 23, cy: 22, r: 21, fill: 'currentColor', opacity: 0.09 + 0.16 * level }),
        h('path', {
          fill: 'currentColor',
          d: 'M4 24C4 15 12 10 21 10c11 0 16 9 20 10c0-4 3-7 10-7c0 5-1 8-5 10c4 1 5 4 5 8c-5 1-9-1-11-5c-4 5-9 11-19 11C11 37 4 33 4 24Z',
        }),
        h('path', { fill: CARD, opacity: .91, d: 'M5 26c5 2 10 1 16 0c7-2 11-2 17 1c-4 6-10 9-17 9c-9 0-14-4-16-10Z' }),
        h('path', { fill: 'currentColor', d: 'M19 25c2 7 9 8 13 6c-4-1-5-5-6-7' }),
        h('circle', { cx: 14, cy: 21, r: 2.1, fill: CARD }),
        h('path', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', d: 'M8 27q4 4 8 0' }),
        [0, 1, 2].map(i => h('circle', {
          key: i, cx: 33 + 4 * i, cy: 10 - [0, 4, 2][i],
          r: (listening ? 1.5 : 1) + level * (i === 1 ? 1.4 : 0.7), fill: 'currentColor', opacity: .4 + i * .2,
        })),
      )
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

    function TurboWarmup({ version }) {
      const [status, setStatus] = useState(null)
      const [pending, setPending] = useState(false)
      const [error, setError] = useState('')
      const endpoint = '/voice/turbo'
      useEffect(() => {
        if (pending) return
        const controller = new AbortController()
        const { signal } = controller
        let timer
        const load = async () => {
          clearTimeout(timer)
          try {
            const next = await request(endpoint, { signal })
            if (signal.aborted) return
            setStatus(next)
            setError('')
            timer = setTimeout(load, next.phase === 'loading' ? 1500 : next.phase === 'speaking' ? 3500 : 12000)
          } catch (err) { if (!signal.aborted) setError(err.message) }
        }
        void load()
        window.addEventListener?.('focus', load)
        return () => { clearTimeout(timer); controller.abort(); window.removeEventListener?.('focus', load) }
      }, [endpoint, version, pending])
      async function act(action) {
        setPending(true)
        setError('')
        try { setStatus(await request(endpoint, jsonPost({ action }))) }
        catch (err) { setError(err.message) }
        finally { setPending(false) }
      }
      const phase = status?.phase
      const cold = phase === 'cold'
      return h('div', { style: { ...styles.fieldHint, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 } },
        h('span', { role: 'status', style: { flex: '1 1 145px', color: error || status?.message ? DANGER : MUTED } },
          error || status?.message || (phase === 'loading' ? '正在预热本机 V5 Turbo，首次加载需要一些时间…'
            : phase === 'speaking' ? 'V5 Turbo 正在合成…'
            : phase === 'ready' ? 'V5 Turbo 已就绪 · ' + (status.playback === 'semantic' ? '流式朗读' : '分句朗读')
            : cold ? 'V5 Turbo 尚未加载。提前预热可以缩短等待时间。' : '正在读取模型状态…')),
        phase && phase !== 'speaking' ? h('button', {
          type: 'button', style: styles.linkButton, disabled: pending, onClick: () => act(cold ? 'prepare' : 'release'),
        }, cold ? '预热 V5 Turbo' : phase === 'loading' ? '取消预热' : '释放模型') : null,
      )
    }

    function useNativeSpeech(version, voice, turboVoiceId) {
      const [state, setState] = useState(null)
      const [pending, setPending] = useState('')
      const [issue, setIssue] = useState(null)
      const [loadError, setLoadError] = useState('')
      const endpoint = '/voice/native'
      useEffect(() => {
        if (pending) return
        const controller = new AbortController()
        const signal = controller.signal
        const load = async () => {
          try {
            const data = await request(endpoint, { signal })
            if (signal.aborted) return
            setLoadError('')
            setState(data)
            voice.useNativeOutput(data.output.active)
          } catch (err) { if (!signal.aborted) setLoadError(err.message) }
        }
        const refresh = () => {
          void load()
          void voice.profile().catch(err => { if (!signal.aborted) setLoadError(err.message) })
        }
        void load()
        window.addEventListener?.('focus', refresh)
        return () => { controller.abort(); window.removeEventListener?.('focus', refresh) }
      }, [endpoint, pending, version, voice, turboVoiceId])
      async function change(channel, engine, enabled) {
        if (pending || !state) return
        setPending(channel)
        setIssue(null)
        if (channel !== 'warmup') voice.leave()
        try {
          const next = await request(endpoint, jsonPost({ channel, engine, enabled, revision: state.revision }))
          voice.useNativeOutput(next.output.active)
          setState(next)
          if (channel === 'output') await voice.profile()
        } catch (err) { setIssue({ target: channel === 'warmup' ? engine : channel, message: err.message }) }
        finally { setPending('') }
      }
      return { state, pending, change, issue, loadError, clearError: () => setIssue(null) }
    }

    function NativeControls({ native, registry, saving, onRefresh, startup, onManage, children }) {
      const { state, pending, change, issue, loadError } = native
      function select(channel, label, choices) {
        const status = state?.[channel]
        const error = issue?.target === channel ? issue.message : status?.message
        const active = status?.name || status?.selected || '尚未就绪'
        const hint = pending === channel ? '正在切换…' : !status ? (loadError ? '' : '读取中…')
          : !status.available ? '请在 DSH 中启用' + (channel === 'input' ? '语音输入' : '朗读') + '插件。'
            : status.active ? '' : (status.automatic ? '自动选择 · ' : '当前 · ') + active
        return h('div', { style: { minWidth: 0 } },
          h(VoiceSelect, {
            label, value: status?.choice || 'official',
            choices: [['official', '跟随 DSH'], ...choices,
              ...(status?.choice && status.choice !== 'official' && !choices.some(([id]) => id === status.choice)
                ? [[status.choice, '当前引擎不可用，请重新选择', true]] : [])],
            disabled: saving || Boolean(pending) || !registry || !status || (!status.available && status.choice === 'official'),
            onChange: engine => change(channel, engine),
          }),
          error || hint ? h('div', { style: { ...styles.fieldHint, marginTop: 4, color: error ? DANGER : MUTED }, role: error ? 'alert' : 'status' }, error || hint) : null,
        )
      }
      return h(React.Fragment, null,
        h(SettingsCard, {
          title: '朗读',
          badge: saving || pending === 'warmup' ? h(StatusBadge, null, '保存中') : h('div', { style: { ...styles.row, gap: 12 } },
            h('button', { type: 'button', style: styles.linkButton, disabled: !!pending, onClick: onRefresh }, '重新检测'),
            h('button', { type: 'button', style: styles.linkButton, onClick: () => onManage('tts', state?.output?.choice) }, '合成模型')),
        },
          select('output', '朗读引擎', engineChoices(registry?.tts, 'read')),
          children,
          startup('tts', state?.output?.choice),
          loadError ? h('div', { style: styles.inlineError, role: 'alert' }, loadError) : null,
        ),
        h(SettingsCard, { title: '听写', badge: h('button', {
          type: 'button', style: styles.linkButton, onClick: () => onManage('asr', state?.input?.choice),
        }, '识别模型') },
          select('input', '听写引擎', engineChoices(registry?.asr, 'dictate')),
          state?.input?.active ? h('div', { style: styles.fieldHint }, '识别结果填入输入框，可编辑后再发送。') : null,
          startup('asr', state?.input?.choice),
        ),
      )
    }

    function voiceSelection(settings, catalog) {
      const { voiceId, modelId } = settings
      const engine = catalog?.engine
      const voices = catalog?.voices || []
      const selected = voiceId ? voices.find(v => v.id === voiceId) : voices[0]
      const missingModel = Boolean(engine && modelId && !engine.models?.includes(modelId))
      const options = voices.map(v => [v.id, voiceLabel(v)])
      if (catalog && voiceId && !selected) options.unshift([voiceId, '音色已不可用，请重新选择'])
      return { engine, selected, missingModel, options, available: Boolean(engine?.available && selected && !missingModel) }
    }

    function VoiceFields({ settings, selection, conversation, disabled, onChange, onPreview, onVoices, voice, state, showActivity }) {
      const { provider, voiceId, modelId, speed } = settings
      const { engine, selected, missingModel, options, available } = selection
      const canSpeak = available && !disabled && !state.mic && !state.speaking
      const speeds = provider !== 'deepseek' && engine?.speeds?.length ? engine.speeds : [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
      const speedOptions = speeds.includes(speed) ? speeds : [...speeds, speed].sort((a, b) => a - b)
      const demo = selected?.language?.startsWith('en')
        ? 'Hi, I am here. What shall we work on today?'
        : selected?.language === 'ja' ? 'こんにちは。今日は何をしましょうか。'
          : selected?.language === 'ko' ? '안녕하세요. 오늘은 무엇을 할까요?'
            : selected?.language === 'yue' ? '你好，今日我哋一齊做啲乜嘢？'
              : '我在。今天有什么事，想和我一起做？'
      const level = Math.max(state.level || 0, state.outputLevel || 0)
      return h(React.Fragment, null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(74px, 27%)', gap: 9 } },
          h(VoiceSelect, {
            label: conversation ? '对话音色' : '朗读音色', value: voiceId || selected?.id || '', choices: options,
            disabled, onChange: voiceId => onChange({ voiceId }),
          }),
          h(VoiceSelect, {
            label: conversation ? '对话语速' : '语速', value: speed, choices: speedOptions.map(n => [n, n + '×']),
            disabled, onChange: n => onChange({ speed: Number(n) }),
          }),
        ),
        engine?.models?.length > 1 || missingModel ? h(VoiceSelect, {
          label: conversation ? '对话模型' : '朗读模型', value: modelId || engine.defaultModel || engine.models?.[0] || '',
          choices: [
            ...(missingModel ? [[modelId, '模型已不可用，请重新选择'], ['', '跟随引擎默认']] : []),
            ...(engine.models || []).map(m => [m, m]),
          ],
          disabled, onChange: modelId => onChange({ modelId }),
        }) : null,
        engine && !engine.available ? h('div', { style: styles.noticeCard }, engine.message || '暂无可用声音。')
          : provider === 'configured' && engine?.remote ? h('div', { style: styles.fieldHint }, '合成文本会发送到配置的远程语音服务。') : null,
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 } },
          showActivity ? h(React.Fragment, null,
            h(VoiceMark, { level, listening: Boolean(state.mic) }),
            h('span', { role: 'status', style: styles.fieldLabel }, voiceStatus(state)),
            h(VoiceMeter, { active: true, level }),
          ) : provider === 'v5turbo'
            ? h('button', { type: 'button', style: styles.linkButton, onClick: onVoices }, '管理参考音色')
            : h('span', { style: styles.fieldHint }, provider === 'deepseek' ? '云端合成' : '本机合成'),
          h('span', { style: styles.spacer }),
          showActivity ? h(VoiceControls, { voice, state }) : h('button', {
            type: 'button', disabled: !canSpeak, style: { ...styles.primaryButton, ...(!canSpeak ? styles.disabled : {}) },
            onClick: () => onPreview(demo, { ...settings, voiceId: selected.id }, conversation ? 'conversation' : 'read'),
          }, conversation ? '试听对话声音' : '试听声音'),
        ),
      )
    }

    const callModes = [['smart', '智能插话'], ['steer', '即时引导'], ['queue', '排队执行']]

    function CallOptions({ settings, save, disabled, active }) {
      const [prompt, edit] = useState(settings.callPrompt || '')
      const select = (label, key, choices, locked = false) => h(VoiceSelect, {
        label, value: settings[key], choices, disabled: disabled || locked,
        onChange: value => save({ [key]: key.endsWith('Ms') ? Number(value) : value }),
      })
      const times = values => values.map(n => [n, n + ' 毫秒'])
      return h(React.Fragment, null,
        h('div', { style: { ...voiceGrid, marginTop: 14 } },
          select('忙碌时', 'voiceMode', callModes),
          select('语音检测灵敏度', 'sensitivity', [['low', '低 · 环境嘈杂'], ['normal', '标准'], ['high', '高 · 轻声']]),
        ),
        h('div', { style: styles.fieldHint }, '智能模式下，补充内容在下一步引导当前任务，说“做完后再…”可排队。通话中可临时切换。'),
        h(VoiceToggle, { label: '连续合并', hint: '从最后发声开始计时，接着说可合成一条消息。关闭后每段单独发送。',
          value: settings.mergeSpeech, onChange: mergeSpeech => save({ mergeSpeech }), disabled }),
        h(VoiceToggle, { label: '通话声音线索', value: settings.liveSounds, disabled,
          hint: '把音高变化、短响等提示随文字发给会话。已选本机原声模型时也会检测背景声和重叠人声，最多额外等待 2.5 秒。',
          onChange: liveSounds => save({ liveSounds }) }),
        h('div', { style: { ...voiceGrid, marginTop: 10 } },
          select('静音多久断句', 'silenceMs', times([350, 500, 700, 900])),
          select('静音多久发送', 'submitMs', times([1000, 1200, 1600, 2200]), !settings.mergeSpeech),
        ),
        h(VoiceToggle, { label: '语音停止当前轮次', hint: '开启后可说“停止当前任务，改为列提纲”。识别可能出错。后台转写、合成请单独取消。',
          value: settings.voiceStop, onChange: voiceStop => save({ voiceStop }), disabled }),
        h('label', { style: { ...styles.field, marginTop: 14 } },
          h('span', { style: styles.fieldLabel }, '通话专属提示词'),
          h('textarea', { 'aria-label': '通话专属提示词', rows: 3, maxLength: 800, value: prompt, disabled,
            placeholder: '留空可关闭', onChange: event => edit(event.target.value),
            style: { ...styles.textarea, width: '100%', height: 'auto', minHeight: 72, boxSizing: 'border-box' } }),
        ),
        h('div', { style: styles.fieldHint }, '只在通话会话生效，随请求发送给当前模型，可能保留在会话历史中。请勿填写秘密。'),
        h('button', { type: 'button', style: styles.linkButton, disabled: disabled || prompt === (settings.callPrompt || ''),
          onClick: () => save({ callPrompt: prompt.trim() }) }, '保存提示词'),
        active ? h('div', { style: styles.noticeCard }, '保存语音设置会结束本次通话。') : null,
      )
    }

    function VoicePage({ sessionId, registry, wide, onManage, onVoices, onRefresh }) {
      // Only the conversation pane observes replies. Its settings and previews
      // still work while the host is loading (or closing) that conversation.
      const [runtime, state] = useConversation(sessionId || undefined)
      const voice = useMemo(() => ({
        ...runtime, profile: patch => runtime.profile(patch, null),
      }), [runtime])
      useEffect(() => voice.attachPanel(), [voice])
      const [pending, setPending] = useState(null)
      const saving = Boolean(pending)
      const [error, setError] = useState('')
      const [version, bump] = useState(0)
      const profile = state.profile
      const settings = pending && profile ? { ...profile.settings, ...pending } : profile?.settings
      const native = useNativeSpeech(version, voice, profile?.settings.turboVoiceId || '')
      const nativeTurbo = native.state?.output?.choice === 'v5turbo'
      const linked = settings?.conversationEngine === 'follow'
      const catalog = useEngineCatalog(nativeTurbo || !linked ? 'v5turbo' : settings?.provider, version)
      useEffect(() => {
        let live = true
        void voice.profile().catch(e => { if (live) setError(e.message) })
        return () => { live = false }
      }, [voice, version])
      const refresh = () => { native.clearError(); setError(''); bump(n => n + 1); onRefresh() }
      async function save(fields) {
        if (!settings || saving) return
        setError('')
        setPending(fields)
        if (fields.reply || fields.announce) voice.unlock()
        try {
          await voice.profile({ revision: settings.revision, ...fields })
        } catch (err) { setError(err.message) } finally { setPending(null) }
      }
      const retry = h('button', { type: 'button', style: styles.ghostButton, onClick: refresh }, '刷新')
      if (!settings) return h('div', { style: styles.settingsBody }, error || '正在读取声音设置…', retry)
      const { provider, inputEngine, reply } = settings
      const busy = !registry || saving || Boolean(native.pending)
      const conversation = voiceSelection(settings, catalog)
      const activity = !state.mic && state.speaking
      const panelError = error || (!state.conversation && state.error)
      const readingPreview = nativeTurbo && (linked || state.previewSource === 'read')
      const disclaimer = voiceDisclaimer(settings)
      function fields(target, selection, isConversation, onChange) {
        return h(VoiceFields, {
          settings: target, selection, conversation: isConversation, disabled: busy,
          voice, state, onChange, onVoices,
          showActivity: activity && (isConversation ? !readingPreview : readingPreview),
          onPreview: voice.preview,
        })
      }
      const turbo = {
        provider: 'v5turbo', voiceId: settings.turboVoiceId || '', speed: settings.turboSpeed || 1,
        revision: settings.revision, modelId: '',
      }
      function saveTurbo(patch) {
        return save('voiceId' in patch ? { turboVoiceId: patch.voiceId } : { turboSpeed: patch.speed })
      }
      const conversationEngine = h(VoiceSelect, {
        label: '对话', caption: '对话朗读', value: settings.conversationEngine, disabled: busy,
        choices: [['follow', '沿用朗读设置'], ...engineChoices(registry?.tts, 'conversation')],
        onChange: conversationEngine => save({ conversationEngine }),
      })
      const warmup = h(TurboWarmup, { version: native.state?.revision })
      function startup(kind, engine) {
        const item = native.state?.warmups?.find(row => row.kind === kind && row.engine === engine)
        if (!item) return null
        return h(VoiceToggle, {
          label: '启动时自动预热 ' + item.name, value: item.enabled, disabled: busy,
          hint: native.issue?.target === item.id ? native.issue.message : item.message || item.hint,
          onChange: enabled => native.change('warmup', item.id, enabled),
        })
      }
      return h('div', { style: styles.settingsBody },
        h('div', { style: wide ? twoColumns : undefined },
          h(NativeControls, { native, registry, saving, startup, onManage, onRefresh: refresh },
            nativeTurbo ? fields(turbo, voiceSelection(turbo, catalog), false, saveTurbo) : null,
            nativeTurbo ? warmup : null,
            panelError ? h('div', { style: styles.inlineError, role: 'alert' }, panelError, retry) : null,
          ),
        ),
        h(SettingsCard, {
          title: '语音对话',
          description: '点击输入框里听写旁的声波按钮开始对话，停顿后自动发送。',
        },
          h('div', { style: wide ? { ...twoColumns, columnGap: 24 } : undefined },
            h('div', { style: { minWidth: 0 } },
              conversationEngine,
              linked ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
                !provider ? followUnavailable : !catalog ? '正在读取朗读设置…'
                  : conversation.available ? (provider === 'deepseek' ? 'DSH · ' : '') + voiceLabel(conversation.selected) + ' · ' + settings.speed + '×'
                    : catalog.engine?.message || '声音不可用，请检查上方的「朗读」设置。',
              ) : fields(settings, conversation, true, save),
              linked && !nativeTurbo && activity ? h(VoiceControls, { voice, state }) : null,
              !linked && !nativeTurbo ? warmup : null,
              !linked && !nativeTurbo ? startup('tts', 'v5turbo') : null,
              disclaimer ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } }, disclaimer) : null,
              provider === 'deepseek' && !settings.allowDeepSeekTts && conversation.available && (reply !== 'off' || settings.announce)
                ? h('div', { style: styles.noticeCard }, '自动朗读已暂停。开始语音对话时可确认发送文字用于合成。') : null,
              h('div', { style: voiceGrid },
                h(VoiceSelect, {
                  label: '语音识别', value: inputEngine, choices: engineChoices(registry?.asr, 'listen'),
                  onChange: inputEngine => save({ inputEngine }), disabled: busy,
                }),
                h(VoiceSelect, {
                  label: '自动朗读回复', value: reply, choices: [['off', '仅语音对话'], ['brief', '只读要点'], ['full', '逐句朗读']],
                  onChange: reply => save({ reply }), disabled: saving,
                }),
              ),
              inputEngine !== native.state?.input?.choice ? startup('asr', inputEngine) : null,
              h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
                reply === 'brief' ? '提取最后一条回复的首尾句。'
                  : reply === 'off' ? '也可点击回复下的朗读按钮。' : '只读新回复的正文。',
                reply !== 'off' && native.state?.output?.active ? '当前仅在语音对话时自动播放。' : null),
              inputEngine === 'deepseek' && !profile.cloud.asr.available
                ? h('div', { style: styles.noticeCard }, profile.cloud.asr.reason || '云端识别暂不可用。')
                : inputEngine === 'sensevoice' && !profile.local.available
                  ? h('div', { style: styles.noticeCard }, '未找到本地识别服务。') : null,
            ),
            h('div', { style: wide ? { borderLeft: '1px solid ' + LINE, paddingLeft: 24, minWidth: 0 } : undefined },
              h(CallOptions, { key: profile.settings.callPrompt, settings, save, disabled: saving, active: !!state.mic }),
              h(VoiceToggle, { label: '说话打断朗读', hint: '开口可打断旧声音。关闭后播放期间暂停检测。建议佩戴耳机。', value: settings.interrupt, onChange: interrupt => save({ interrupt }), disabled: saving }),
              h(VoiceToggle, { label: '播报任务结果', hint: '在使用工具的回合结束时提示完成或报错。', value: settings.announce, onChange: announce => save({ announce }), disabled: saving }),
            ),
          ),
        ),
      )
    }

    function RecordingsPage(props) {
      const {
        recordings, loaded, rootInfo, sessionAudio, attachingId, busy,
        onOpen, onDelete, onRefresh, onImport, onImportAttachment,
      } = props
      return h('div', { style: styles.home },
        h('div', { style: styles.homeToolbar },
          h('span', { style: styles.sectionLabel }, `录音 · ${recordings.length}`),
          h('span', { style: styles.spacer }),
          h('button', { type: 'button', style: styles.iconButton, title: '刷新列表', onClick: onRefresh }, iconRefresh),
        ),
        h('div', { style: styles.homeList },
          recordings.length === 0
            ? h('div', { style: styles.homeEmpty },
                h('div', { style: styles.emptyIcon }, '🎙'),
                h('div', { style: styles.emptyTitle }, loaded ? '还没有录音' : '正在读取…'),
                h('div', { style: styles.emptyText },
                  `点击右上角「导入录音」，或把音频文件拖到这个面板里。支持 WAV、MP3、M4A、AAC、OGG、FLAC，单个文件不超过 ${MAX_SIZE_LABEL}、时长不超过 ${MAX_DURATION_LABEL}。`,
                ),
                h('div', { style: { marginTop: 12 } },
                  h('button', { type: 'button', style: { ...styles.primaryButton, ...(busy ? styles.disabled : {}) }, disabled: busy, onClick: onImport }, '导入录音'),
                ),
              )
            : recordings.map(recording => h('div', { key: recording.id, style: styles.homeRow },
                h('button', {
                  type: 'button', title: recording.title, onClick: () => onOpen(recording),
                  style: { ...styles.heading, flex: 1, cursor: 'pointer', textAlign: 'left', padding: '6px 0',
                    background: 'transparent', color: INK, border: 'none' },
                },
                  h('span', { style: { ...styles.listDot, background: statusColorOf(recording) } }),
                  h('span', { style: styles.listMain },
                    h('span', { style: styles.homeRowTitle }, recording.title),
                    h('span', { style: styles.listMeta },
                      [formatClock(recording.durationMs / 1000), formatDate(recording.createdAt), transcribeShort(recording)].filter(Boolean).join(' · '),
                    ),
                  ),
                ),
                h('button', { type: 'button', style: styles.button, 'aria-label': '分析 · ' + recording.title,
                  onClick: () => onOpen(recording, 'analysis') }, '分析'),
                h('button', { type: 'button', style: styles.listDelete, title: '删除这条录音',
                  onClick: () => onDelete(recording) }, '×'),
              )),
        ),
        sessionAudio.length > 0
          ? h('div', { style: styles.homeSection },
              h('div', { style: { fontSize: 11, color: MUTED, marginBottom: 2 } }, `会话附件 · ${sessionAudio.length}`),
              sessionAudio.map((item) => {
                const existing = recordings.find((recording) => recording.id === item.recordingId)
                return h('div', { key: item.attachmentId, style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 } },
                  h('span', { title: item.name, style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11 } }, item.name),
                  h('span', { style: { fontSize: 10, color: MUTED } }, item.bytes ? formatBytes(item.bytes) : ''),
                  h('button', {
                    type: 'button', style: { ...styles.button, ...(!existing && busy ? styles.disabled : {}) },
                    disabled: !existing && busy,
                    onClick: () => (existing ? onOpen(existing) : onImportAttachment(item)),
                  }, existing ? '打开' : (attachingId === item.attachmentId ? '导入中…' : '导入')),
                )
              }),
            )
          : null,
        rootInfo?.path
          ? h('div', { style: styles.homeSection }, h('div', { style: styles.hint }, `录音保存在：${rootInfo.path}`))
          : null,
      )
    }

    function dialogueDraft(text, roles, voices) {
      const rows = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      const cast = new Map()
      const lines = []
      let invalid = ''
      for (const [i, row] of rows.entries()) {
        const parts = /^([^:：]{1,40})[:：]\s*(.+)$/.exec(row)
        if (!parts || !parts[1].trim() || !parts[2].trim()) { invalid = '请检查第 ' + (i + 1) + ' 行，每行填写“角色：台词”。'; break }
        const role = parts[1].trim()
        if (!cast.has(role)) cast.set(role, Object.hasOwn(roles, role) ? roles[role] : suggestActor(voices, parts[2], cast.size))
        lines.push({ role, text: parts[2].trim(), voiceId: cast.get(role) })
      }
      if (!invalid && (rows.length < 2 || rows.length > 40)) invalid = '每行一位角色的台词，共 2 至 40 行。'
      if (!invalid && lines.some(line => !voices.some(v => v.id === line.voiceId))) invalid = '请为每个角色选择可用音色。'
      return { cast, lines, invalid, length: lines.reduce((sum, line) => sum + line.text.length, 0) }
    }

    function TtsPage(props) {
      const {
        status, history, text, setText, title, setTitle, modelId, setModelId, voiceId, setVoiceId,
        speed, setSpeed, sending, wide, onSynthesize, onCancel,
        onDelete, onReuse, onCheck, onConfigure, onOpenVoices, checking,
        creator, onCreator, dialogue, setDialogue, roles, setRoles, gap, setGap, onRefreshCatalog,
      } = props
      const engine = status?.engine || {
        available: false, configured: false, label: '正在读取…', message: '', hint: '',
        maxTextLength: 5000, speeds: [1], models: [], defaultModel: '',
      }
      const voices = Array.isArray(status?.voices) ? status.voices : []
      const speeds = Array.isArray(engine.speeds) && engine.speeds.length > 0 ? engine.speeds : [1]
      const models = Array.from(new Set([
        engine.defaultModel,
        ...(Array.isArray(engine.models) ? engine.models : []),
      ].filter(Boolean)))
      const maxText = Number(engine.maxTextLength) || 5000
      const running = history.find((record) => record.status === 'running') || null
      const script = dialogue ? dialogueDraft(text, roles, voices) : null
      const length = script ? script.length : text.length
      const availableVoice = voices.some(v => v.id === voiceId)
      const canSynthesize = Boolean(
        engine.available && text.trim() && length <= maxText && (script ? !script.invalid : availableVoice)
        && (!models.length || modelId) && !sending && !running,
      )

      const editor = h('div', { style: styles.ttsEditor },
        h('div', { style: styles.ttsHead },
          h('span', { style: styles.sectionLabel }, '文本'),
          h('span', { style: { ...styles.muted, color: length > maxText ? DANGER : MUTED } }, `${length} / ${maxText}`),
        ),
        h('input', {
          style: { ...styles.input, width: '100%', boxSizing: 'border-box', marginTop: 6 },
          placeholder: '标题（可选，默认取第一行）',
          value: title,
          onChange: (event) => setTitle(event.target.value),
        }),
        h('textarea', {
          style: styles.ttsTextarea,
          rows: wide ? 13 : 7,
          'aria-label': '合成文本',
          placeholder: dialogue ? '主持人：今天一起听听这段录音。\n嘉宾：好，我们开始吧。' : '输入要朗读的文字，或从「录音与分析」选择一段原文。',
          value: text,
          onChange: (event) => setText(event.target.value),
        }),
        script ? h('div', null,
          script.invalid ? h('div', { style: styles.hint }, script.invalid) : null,
          h('div', { style: voiceGrid }, [...script.cast].slice(0, 40).map(([role, value]) =>
            h(VoiceSelect, {
              key: role, label: role + ' 的音色', value,
              choices: [...(value && !voices.some(v => v.id === value) ? [[value, '已失效，请重选']] : []), ...voices.map(v => [v.id, voiceLabel(v)])],
              onChange: id => setRoles(previous => ({ ...previous, [role]: id })),
            }))),
          script.cast.size > 1 && new Set(script.cast.values()).size === 1 && !script.invalid
            ? h('div', { style: styles.hint }, '所有角色目前共用一个音色，可以分别调整。') : null,
        ) : null,
        models.length > 0 && (models.length > 1 || creator !== 'v5turbo')
          ? h('div', { style: { ...styles.toolbar, marginTop: 8, marginBottom: 4 } },
              h('span', { style: styles.sectionLabel }, '模型'),
              h('select', {
                style: { ...styles.select, flex: 1, minWidth: 0 },
                value: modelId || models[0],
                disabled: !engine.available,
                title: '选择合成模型',
                onChange: (event) => setModelId(event.target.value),
              }, models.map((model) => h('option', { key: model, value: model },
                `${model}${model === engine.defaultModel ? '（默认）' : ''}`))),
            )
          : null,
        h('div', { style: { ...styles.toolbar, marginTop: models.length > 0 ? 0 : 8 } },
          dialogue ? h('select', {
            'aria-label': '台词间隔', style: { ...styles.select, flex: 1, minWidth: 0 }, value: gap,
            onChange: event => setGap(Number(event.target.value)),
          }, [...new Set([0, 200, 360, 500, 800, 1200, gap])].map(n => h('option', { key: n, value: n }, '间隔 ' + n + ' ms'))) : h('select', {
            'aria-label': '合成音色',
            style: { ...styles.select, flex: 1, minWidth: 0 },
            value: voiceId,
            disabled: !engine.available || voices.length === 0,
            onChange: (event) => setVoiceId(event.target.value),
          },
            voices.length && voiceId && !availableVoice ? h('option', { value: voiceId }, '音色已失效，请重选') : null,
            voices.length === 0
              ? h('option', { value: '' }, '没有可用音色')
              : voices.map((voice) => h('option', { key: `${voice.id}:${voice.versionId || ''}`, value: voice.id },
                  `${voiceLabel(voice)}${voice.versionLabel ? ` · ${voice.versionLabel}` : ''}`)),
          ),
          h('select', {
            style: { ...styles.select, flex: 'none', width: 78 },
            value: speed,
            disabled: !engine.available,
            onChange: (event) => setSpeed(Number(event.target.value)),
          }, speeds.map((value) => h('option', { key: value, value }, `${formatSpeed(value)}×`))),
          running
            ? h('button', { type: 'button', style: styles.button, onClick: () => onCancel(running) }, '取消')
            : h('button', {
                type: 'button',
                style: { ...styles.primaryButton, ...(canSynthesize ? {} : styles.disabled) },
                disabled: !canSynthesize,
                onClick: () => onSynthesize(script?.lines),
              }, sending ? '提交中…' : '合成语音'),
        ),
        h('div', { style: styles.hint },
          creator === 'deepseek' ? '合成时会将文字发送给 DeepSeek，可能产生费用。' : engine.remote ? '合成文本会发送到配置的远程语音服务。' : creator === 'v5turbo'
            ? '在本机生成一份 48 kHz WAV。首次加载模型可能需要几十秒。'
            : '成品保存合成时使用的模型、音色和设置，可试听和下载 WAV。',
          engine.available ? null : h('span', { style: { display: 'block', marginTop: 3 } }, '引擎未连接时仍可编辑文本和选择历史记录。'),
        ),
        status && (!engine.available || !voices.length)
          ? creator === 'configured'
            ? h('div', { style: { marginTop: 10 } }, h(TtsEngineCard, { engine, onCheck, onConfigure, checking, needsVoice: engine.available && !voices.length }))
            : h('div', { style: styles.noticeCard }, engine.message || '没有可用音色。',
                creator === 'deepseek' ? h('button', { type: 'button', style: styles.linkButton, onClick: onRefreshCatalog }, '重新检测') : null)
          : null,
      )

      const historyPane = h('div', { style: styles.ttsHistoryWrap },
        h('div', { style: styles.ttsHead },
          h('span', { style: styles.sectionLabel }, `历史 · ${history.length}`),
          h('span', { style: styles.spacer }),
          h('button', { type: 'button', style: styles.linkButton, onClick: onOpenVoices }, '音色库'),
        ),
        history.length === 0
          ? h('div', { style: { ...styles.muted, marginTop: 8 } }, '还没有合成记录。')
          : history.map((record, index) => h(TtsRecordCard, {
              key: record.id, recent: index === 0,
              record,
              onCancel,
              onDelete,
              onReuse,
            })),
      )

      return h('div', { style: styles.pageScroll },
        h('div', { style: voiceGrid },
          h(VoiceSelect, {
            label: '合成引擎', value: creator, disabled: !props.registry || sending,
            choices: [
              ...engineChoices(props.registry?.tts, 'create'),
              ...(props.registry && !props.registry.tts.some(row => row.id === creator)
                ? [[creator, '原引擎不可用，请重新选择', true]] : []),
            ],
            onChange: onCreator,
          }),
          h(VoiceSelect, {
            label: '配音方式', value: dialogue ? 'dialogue' : 'single', choices: [['single', '单人朗读'], ['dialogue', '多角色对话']],
            onChange: next => setDialogue(next === 'dialogue'),
          }),
        ),
        h('div', { style: styles.buttonRow },
          !dialogue ? h('button', { type: 'button', style: styles.linkButton, onClick: props.onUseConversationVoice, disabled: sending }, '使用对话音色') : null,
          h('span', { style: styles.spacer }),
          h('button', { type: 'button', style: styles.linkButton, onClick: props.onManage }, '管理合成模型'),
        ),
        engine.available
          ? h('div', { style: styles.chipRow },
              h('span', { style: { ...styles.chip, background: SUCCESS_BG, color: SUCCESS } }, creator === 'v5turbo' ? '本地合成' : '引擎可用'),
              creator === 'v5turbo' ? h('span', { style: styles.chip }, 'WAV · 48 kHz · 单声道') : h('span', { style: styles.chip }, engine.label),
              engine.version && creator !== 'v5turbo' ? h('span', { style: styles.chip }, String(engine.version).replace(/^(?=\d)/, 'v')) : null,
            )
          : null,
        h('div', { style: { ...(wide ? styles.ttsTwoCol : styles.ttsStack), marginTop: 16 } }, editor, historyPane),
      )
    }

    function TtsRecordCard({ record, recent, onCancel, onDelete, onReuse }) {
      const running = record.status === 'running'
      return h('div', { style: styles.ttsRecord },
        h('div', { style: styles.ttsRecordHead },
          h('span', { style: styles.ttsRecordTitle, title: record.title }, record.title),
          h('span', { style: { ...styles.badge, ...ttsBadgeStyle(record.status) } }, ttsStatusLabel(record.status)),
        ),
        h('div', { style: styles.ttsRecordMeta },
          [record.lines?.length ? record.lines.length + ' 行台词' : '', record.providerId === 'v5turbo' ? 'V5 Turbo' : record.modelId || record.provider, record.voiceName, record.voiceVersionLabel, `${formatSpeed(record.params?.speed)}×`, formatDate(record.createdAt)].filter(Boolean).join(' · '),
        ),
        running ? progressBar(record.progress || 0.05) : null,
        record.error ? h('div', { style: styles.inlineError }, record.error) : null,
        record.status === 'done'
          ? h('div', null,
              h('audio', {
                controls: true,
                preload: recent ? 'metadata' : 'none',
                src: ttsAudioUrl(record.id),
                style: styles.ttsAudio,
              }),
              h('div', { style: styles.exportRow },
                h('a', {
                  style: styles.link,
                  href: ttsAudioUrl(record.id),
                  download: `${sanitizeDownloadName(record.title || 'speech')}.wav`,
                }, '下载 WAV'),
                record.durationMs ? h('span', { style: styles.muted }, record.durationMs < 60000 ? clipSeconds(record.durationMs) + ' 秒' : formatDuration(record.durationMs)) : null,
                h('span', { style: styles.spacer }),
                h('button', { type: 'button', style: styles.tinyButton, onClick: () => onReuse(record) }, '再生成'),
                h('button', { type: 'button', style: { ...styles.tinyButton, color: DANGER }, onClick: () => onDelete(record) }, '删除'),
              ),
            )
          : h('div', { style: styles.exportRow },
              running
                ? h('button', { type: 'button', style: styles.button, onClick: () => onCancel(record) }, '取消')
                : h('button', { type: 'button', style: styles.tinyButton, onClick: () => onReuse(record) }, '再生成'),
              h('span', { style: styles.spacer }),
              running
                ? null
                : h('button', { type: 'button', style: { ...styles.tinyButton, color: DANGER }, onClick: () => onDelete(record) }, '删除'),
            ),
      )
    }

    const referenceLanguages = LANGUAGES.filter(([code]) => code !== 'auto')
    const indexLanguages = [['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['es', '西班牙语'], ['ar', '阿拉伯语']]
    const clipSeconds = ms => Math.round(ms) / 1000
    function ReferenceForm({ recordings, selectedId, onCreate, onImport, busy }) {
      const [engine, setEngine] = useState('v5turbo')
      const [name, setName] = useState('')
      const [language, setLanguage] = useState('zh')
      const [recording, setRecording] = useState(selectedId || '')
      const source = recordings.find(item => item.id === recording) || recordings[0]
      const [from, setFrom] = useState('0')
      const [to, setTo] = useState('')
      const [prompt, setPrompt] = useState('')
      const [segments, setSegments] = useState([])
      const [authorized, authorize] = useState(false)
      const [reviewed, review] = useState(false)
      const [issue, setIssue] = useState('')
      const player = useRef(null)
      const startMs = Math.round(Number(from) * 1000)
      const endMs = Math.round(Number(to) * 1000)
      const valid = Boolean(source && from !== '' && to !== '' && startMs >= 0 && endMs <= source.durationMs
        && endMs - startMs >= 3000 && endMs - startMs <= 10000)
      useEffect(() => {
        if (!source) return
        setFrom('0')
        setTo(String(clipSeconds(Math.min(8000, source.durationMs))))
        setPrompt('')
        setSegments([])
        setIssue('')
        const abort = new AbortController()
        request(`/transcript?id=${source.id}`, { signal: abort.signal })
          .then(body => { if (!abort.signal.aborted) setSegments(body?.transcript?.segments || []) })
          .catch(() => {})
        return () => abort.abort()
      }, [source?.id])
      useEffect(() => {
        player.current?.pause()
        authorize(false)
        review(false)
      }, [source?.id, startMs, endMs])
      if (!source) return h('div', { style: styles.noticeCard }, '先导入一段清晰、已获授权的独白。',
        h('button', { type: 'button', style: styles.linkButton, onClick: onImport }, '前往录音与分析'))
      const suggestion = segments.filter(seg => seg.startMs < endMs && seg.endMs > startMs).map(displayText).join(' ')
      const ready = valid && reviewed && authorized && prompt.trim() && name.trim() && !busy
      function field(label, value, change, options = {}) {
        return h('label', { style: { ...styles.field, minWidth: 0 } },
          h('span', { style: styles.fieldLabel }, label),
          h('input', {
            style: { ...styles.input, boxSizing: 'border-box', minWidth: 0, width: '100%' }, value, 'aria-label': label,
            onChange: e => change(e.target.value), ...options,
          }))
      }
      async function play() {
        try {
          setIssue('')
          const audio = player.current
          if (!audio.paused) { audio.pause(); return }
          audio.currentTime = startMs / 1000
          await audio.play()
        } catch { setIssue('播放失败，请重新选择录音。') }
      }
      return h('div', { style: { paddingBottom: 8 } },
        h(VoiceSelect, { label: '参考音色引擎', value: engine, disabled: busy,
          choices: [['v5turbo', 'GPT-SoVITS V5 Turbo'], ['indextts', 'IndexTTS 2.5']],
          onChange: id => { setEngine(id); setLanguage('zh'); authorize(false) } }),
        h(VoiceSelect, {
          label: '样本来源', value: source.id,
          choices: recordings.map(r => [r.id, r.title + ' · ' + formatDuration(r.durationMs)]), onChange: setRecording,
        }),
        h('div', { style: voiceGrid },
          field('起点（秒）', from, setFrom, { type: 'number', min: 0, step: 0.01 }),
          field('终点（秒）', to, setTo, { type: 'number', min: 0, step: 0.01 }),
        ),
        h('audio', {
          ref: player, preload: 'none', src: `${API}/audio?id=${source.id}`,
          onTimeUpdate: e => {
            const audio = e.currentTarget
            if (audio.currentTime * 1000 >= endMs - 80) {
              audio.pause()
              if (valid) review(true)
            }
          },
          onEnded: () => { if (valid) review(true) },
        }),
        h('div', { style: styles.buttonRow },
          h('button', { type: 'button', style: { ...styles.button, ...(!valid ? styles.disabled : {}) }, disabled: !valid, onClick: play }, reviewed ? '再次回听' : '回听所选片段'),
          h('span', { style: styles.muted }, valid ? clipSeconds(endMs - startMs) + ' 秒' + (reviewed ? ' · 已回听' : '') : '请选择 3 至 10 秒的独白。'),
        ),
        h('div', { style: voiceGrid },
          field('参考音色名称', name, setName, { maxLength: 40, placeholder: '例如 我的旁白' }),
          h(VoiceSelect, { label: '样本和合成语言', value: language, choices: engine === 'indextts' ? indexLanguages : referenceLanguages, onChange: setLanguage }),
        ),
        h('label', { style: styles.field },
          h('span', { style: styles.fieldLabel }, '片段原话'),
          h('textarea', {
            style: { ...styles.textarea, minHeight: 58 }, 'aria-label': '片段原话', value: prompt, maxLength: 300,
            placeholder: '逐字核对所选片段说了什么', rows: 2, onChange: e => setPrompt(e.target.value),
          }),
        ),
        suggestion && valid ? h('button', {
          type: 'button', style: styles.linkButton, onClick: () => setPrompt(suggestion.slice(0, 300)),
        }, '填入相交段落的转写，需核对首尾') : null,
        h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
          engine === 'indextts' ? '样本只交给本机 IndexTTS 2.5。试听并启用后，可在语音合成里制作旁白和多角色配音。'
            : '使用本机 V5 Turbo 试听，启用后可用于朗读、对话和语音合成。'),
        h(VoiceToggle, {
          label: '我有权使用这段声音', hint: '将单独保存片段和原话，供全部会话使用。删除原录音不会移除样本。',
          value: authorized, onChange: authorize,
        }),
        issue ? h('div', { style: styles.inlineError }, issue) : null,
        h('div', { style: styles.buttonRow },
          h('button', {
            type: 'button', style: { ...styles.primaryButton, ...(!ready ? styles.disabled : {}) }, disabled: !ready,
            onClick: () => onCreate({ action: 'create', recordingId: source.id, name, language, prompt, engine, authorized, startMs, endMs }),
          }, '保存候选音色'),
          !reviewed ? h('span', { style: styles.fieldHint }, '保存前请完整回听片段。') : null,
        ),
      )
    }

    function ReferenceVoices({ recordings, selectedId, onImport, onUse, version }) {
      const [items, setItems] = useState([])
      const [adding, setAdding] = useState(false)
      const [error, setError] = useState('')
      const [pending, setPending] = useState('')
      const [trial, setTrial] = useState(null)
      const [heard, setHeard] = useState(false)
      const [removeId, setRemoveId] = useState('')
      const control = useRef(null)
      const voice = voiceRuntime.for()
      const [settings, update] = useState(voice.get().profile?.settings)
      const url = '/voice/references'
      const refresh = useCallback(async () => {
        const data = await request(url)
        setItems(data?.items || [])
      }, [url, version])
      useEffect(() => voice.subscribe(state => update(state.profile?.settings)), [voice])
      useEffect(() => {
        void refresh().catch(err => setError(err.message))
        if (!voice.get().profile) void voice.profile().catch(err => setError(err.message))
        return () => control.current?.cancel()
      }, [refresh, voice])
      useEffect(() => () => { if (trial?.src) URL.revokeObjectURL(trial.src) }, [trial])
      async function change(data) {
        setError('')
        setPending(data.action)
        try {
          if (data.id && (data.id === settings?.turboVoiceId || data.id === settings?.voiceId)) voice.leave()
          await request(url, jsonPost(data))
          setAdding(false)
          setTrial(null)
          setRemoveId('')
          await refresh()
        } catch (err) { setError(err.message) } finally { setPending('') }
      }
      async function audition(item) {
        const id = requestKey()
        const controller = new AbortController()
        const cancel = () => {
          controller.abort()
          void request('/voice/cancel', jsonPost({ requestId: id })).catch(() => {})
        }
        voice.stop()
        setError('')
        setPending(item.id)
        setTrial(null)
        setHeard(false)
        control.current = { cancel }
        try {
          const response = await fetch(API + '/voice/reference-preview?requestId=' + id, {
            ...jsonPost({ id: item.id }, controller.signal), credentials: 'same-origin', cache: 'no-store',
          })
          if (!response.ok) {
            const data = await response.json().catch(() => null)
            throw new Error(data?.message || '参考音色试听失败。')
          }
          const blob = await response.blob()
          controller.signal.throwIfAborted()
          setTrial({ id: item.id, src: URL.createObjectURL(blob), proof: response.headers.get('x-preview-id') })
        } catch (err) {
          if (!controller.signal.aborted) setError(err.message)
        } finally { setPending(''); control.current = null }
      }
      async function choose(item) {
        if (!settings) return
        setPending('choose')
        setError('')
        try {
          await voice.profile({ revision: settings.revision, turboVoiceId: item.id })
        } catch (err) { setError(err.message) } finally { setPending('') }
      }
      const action = (title, fn, primary = false, disabled = false) => h('button', {
        type: 'button', disabled: Boolean(disabled || pending), onClick: fn,
        style: { ...(primary ? styles.primaryButton : styles.button), ...(pending || disabled ? styles.disabled : {}) },
      }, title)
      return h(SettingsCard, {
        title: '参考音色 · ' + items.length,
        description: '用一小段授权独白合成新句子。先试听，再决定是否启用。',
        badge: action(adding ? '收起' : '添加参考音色', () => { setAdding(!adding); setError('') }),
      },
        adding ? h(ReferenceForm, {
          recordings: recordings || [], selectedId, onCreate: change, onImport, busy: pending,
        }) : null,
        error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
        items.map(item => {
          const current = settings?.turboVoiceId === item.id
          const usedForChat = settings?.conversationEngine === 'v5turbo' && settings.voiceId === item.id
          const purpose = current && usedForChat ? '朗读和对话音色' : current ? '朗读音色' : usedForChat ? '对话音色' : ''
          return h('div', { key: item.id, style: { borderTop: `1px solid ${LINE}`, paddingTop: 9, marginTop: 10 } },
            h('div', { style: styles.settingsCardHead },
              h('strong', { style: { fontSize: 12, overflowWrap: 'anywhere' } }, item.name),
              h(StatusBadge, { tone: item.enabled ? 'ok' : 'idle' }, item.enabled ? purpose || '已启用' : '候选'),
            ),
            h('div', { style: styles.settingsCardDesc }, [
              item.engine === 'indextts' ? 'IndexTTS 2.5' : 'GPT-SoVITS V5 Turbo',
              (item.engine === 'indextts' ? indexLanguages : referenceLanguages).find(([code]) => code === item.language)?.[1], clipSeconds(item.endMs - item.startMs) + ' 秒',
              item.quality?.rmsDb + ' dBFS', '低电平 ' + item.quality?.quietPercent + '%',
            ].join(' · ')),
            h('details', { style: { marginTop: 5, fontSize: 11, color: MUTED } },
              h('summary', { style: { cursor: 'pointer' } }, '回听原始样本'),
              h('audio', { controls: true, preload: 'none', src: API + '/voice/reference-audio?id=' + item.id, style: styles.ttsAudio }),
            ),
            trial?.id === item.id ? h('audio', {
              controls: true, autoPlay: true, src: trial.src, style: styles.ttsAudio, 'aria-label': '试听候选声音',
              onPlaying: () => setHeard(true), onError: () => setError('试听音频无法播放，请检查本机服务。'),
            }) : null,
            h('div', { style: styles.buttonRow },
              pending === item.id
                ? h('button', { type: 'button', style: styles.button, onClick: () => control.current?.cancel() }, '取消试听')
                : action('试听合成', () => audition(item)),
              !item.enabled && trial?.id === item.id ? action('启用此音色', () => change({ id: item.id, action: 'enable', proof: trial.proof }), true, !heard) : null,
              item.enabled ? action('用于合成', () => onUse(item.engine || 'v5turbo', item.id)) : null,
              item.enabled && item.engine !== 'indextts' && !current ? action('设为朗读音色', () => choose(item), true, !settings) : null,
              item.enabled ? action('停用', () => change({ id: item.id, action: 'disable' })) : null,
              action('移除', () => setRemoveId(item.id)),
            ),
            removeId === item.id ? h('div', { style: styles.noticeCard },
              '将删除此音色的样本和原话。已生成的作品会保留。', purpose ? '请重新选择' + purpose + '。' : '',
              h('div', { style: styles.buttonRow },
                action('确认移除', () => change({ id: item.id, action: 'remove' })), action('保留', () => setRemoveId(''))),
            ) : null,
            purpose && !item.enabled ? h('div', { style: styles.noticeCard }, '当前' + purpose + '已停用，请重新选择。') : null,
          )
        }),
      )
    }

    function VoicesPage({ registry, onRefresh, onUse, ...props }) {
      const [version, bump] = useState(0)
      const groups = forUse(registry?.tts, 'create')
      // Preserve access to custom profiles in voices.json when their engine is disconnected.
      if (registry && !groups.some(row => row.id === 'configured')) groups.push({ id: 'configured', disconnected: true })
      return h('div', { style: styles.settingsBody },
        h(ReferenceVoices, {
          recordings: props.recordings, selectedId: props.selectedId, onImport: props.onImport,
          onUse, version,
        }),
        h('div', { style: { ...styles.ttsHead, margin: '14px 0 6px' } },
          h('span', { style: styles.sectionLabel }, '引擎音色'),
          h('button', {
            type: 'button', style: styles.linkButton, onClick: () => { onRefresh(); bump(n => n + 1) },
          }, '刷新音色'),
        ),
        !registry ? h('div', { style: styles.muted }, '正在读取音色…') : null,
        groups.map(row => h(VoiceGroup, { key: row.id, row, version, onUse, onManage: props.onManage })),
      )
    }

    function VoiceGroup({ row, version, onUse, onManage }) {
      const data = useEngineCatalog(row.id, version, true)
      const presets = (data?.presets || []).filter(item => item.kind !== 'reference')
      const voices = [...presets, ...(data?.mine || [])]
      if (row.disconnected && !voices.length) return null
      const message = row.disconnected ? '未连接对应的合成引擎，已保留原有音色。'
        : data?.engine?.available === false ? data.engine.message || '引擎暂不可用。' : ''
      return h(SettingsCard, {
        title: row.name || '已保存的自定义音色',
        badge: data ? h(StatusBadge, null, voices.length + ' 个音色') : null,
      },
        message ? h('div', { style: styles.fieldHint }, message, ' ',
          h('button', { type: 'button', style: styles.linkButton, onClick: () => onManage(row.id) }, '查看合成模型')) : null,
        !data ? h('div', { style: styles.muted }, '正在读取…')
          : voices.length ? h('div', { style: { ...styles.voiceGrid, marginTop: 6 } }, voices.map(voice => h(VoiceCard, {
              key: voice.kind + ':' + voice.id, voice,
              onUse: !row.disconnected && data.engine?.available && voice.status === 'ready'
                ? () => onUse(row.id, voice.id) : null,
            })))
            : !message ? h('div', { style: styles.fieldHint }, '该引擎没有预置音色。') : null,
      )
    }

    function VoiceCard({ voice, onUse }) {
      return h('div', { style: styles.voiceCard },
        h('div', { style: styles.voiceName, title: voice.name }, voiceName(voice)),
        h('div', { style: styles.voiceMeta }, [voiceLanguage(voice.language), voice.kind === 'custom' ? '我的音色' : '预置'].filter(Boolean).join(' · ')),
        voice.kind === 'custom'
          ? h('div', { style: styles.voiceVersion },
              h('span', { style: styles.chip }, voice.versionLabel || '无可用版本'),
              h('span', { style: styles.chip }, versionStatusLabel(voice.status)),
            )
          : null,
        onUse ? h('button', {
          type: 'button', style: { ...styles.linkButton, marginTop: 5 }, onClick: onUse, 'aria-label': '用于合成 · ' + voiceName(voice),
        }, '用于合成') : null,
      )
    }

    function TtsEngineCard({ engine, onCheck, onConfigure, checking, needsVoice }) {
      const available = Boolean(engine?.available)
      return h('div', { style: { ...styles.card, ...(available ? {} : styles.warnCard) } },
        h('div', { style: styles.cardTitle },
          h('span', null, engine?.label || '合成引擎'),
          h('span', { style: { ...styles.badge, ...(available ? styles.badgeDone : styles.badgeError) } }, available ? '可用' : '未连接'),
        ),
        h('div', { style: styles.muted },
          available
            ? (needsVoice ? '请填写服务支持的音色 ID。' : '文本合成引擎已就绪。')
            : (engine?.message || '还没有配置文本合成引擎。'),
        ),
        h('div', { style: styles.buttonRow },
          h('button', {
            type: 'button', style: styles.primaryButton, onClick: onConfigure,
          }, '配置合成引擎'),
          engine?.configured
            ? h('button', {
                type: 'button', style: { ...styles.button, ...(checking ? styles.disabled : {}) },
                disabled: checking, onClick: onCheck,
              }, checking ? '检测中…' : '重新检测')
            : null,
        ),
      )
    }

    // ---------------------------------------------------------------------
    // Settings

    const SETTINGS_TABS = [
      { id: 'storage', label: '存储与目录' },
      { id: 'privacy', label: '隐私与授权' },
      { id: 'about', label: '关于' },
    ]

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

    function TtsEngineSettings({ engine, busy, onCheck, onSave }) {
      const values = engine?.values || {}
      const previousArgs = (values.args || []).join('\n')
      const [form, setForm] = useState(() => ({
        label: values.label || '',
        mode: values.mode || 'http',
        baseUrl: values.baseUrl || '',
        command: values.command || '',
        argsText: previousArgs,
        model: values.model || '',
        modelsText: (values.models || []).join('\n'),
        voicesText: (values.voiceIds || []).join('\n'),
        apiKey: '',
        clearApiKey: false,
        healthPath: values.healthPath || '',
        skipProbe: Boolean(values.skipProbe),
      }))
      const http = form.mode === 'http'
      const inline = engine?.source === 'inline'
      const modelOptionsId = 'audio-workbench-tts-models'
      const apiKeySet = values.apiKeySet && form.baseUrl.trim().replace(/\/+$/, '') === values.baseUrl
      const disabled = Boolean(busy)
      const missingAddress = !(http ? form.baseUrl : form.command).trim()
      const statusLabel = values.skipProbe ? '已配置 · 跳过检测'
        : engine?.available ? `已就绪 · ${engine.label}` : engine?.configured ? '暂不可用' : engine?.label
      const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }))
      const field = (key, label, attrs = {}, tag = 'input') => h('label', { style: styles.settingsField },
        label,
        h(tag, {
          style: { ...styles.input, minWidth: 0, ...(tag === 'textarea' ? { resize: 'vertical' } : {}) },
          disabled, value: form[key], onChange: (event) => setField(key, event.target.value),
          ...attrs,
        }),
      )
      const checkbox = (key, label) => h('label', { style: { ...styles.row, ...styles.hint } },
        h('input', {
          type: 'checkbox', disabled, checked: form[key], onChange: (event) => setField(key, event.target.checked),
        }),
        label,
      )
      const submit = async (event) => {
        event.preventDefault()
        if (disabled || missingAddress) return
        const lines = (text) => text.split(/\r?\n/).filter((line) => line.trim())
        const input = {
          label: form.label, mode: form.mode, model: form.model, models: lines(form.modelsText), voiceIds: lines(form.voicesText),
        }
        if (http) {
          input.baseUrl = form.baseUrl
          input.healthPath = form.healthPath
          input.skipProbe = form.skipProbe
          if (apiKeySet && form.clearApiKey) input.apiKey = ''
          else if (form.apiKey.trim()) input.apiKey = form.apiKey
        } else {
          input.command = form.command
          if (form.argsText !== previousArgs) input.args = lines(form.argsText)
        }
        if (await onSave(input)) setForm((current) => ({ ...current, apiKey: '', clearApiKey: false }))
      }

      const tone = !engine ? 'idle'
        : engine.available || values.skipProbe ? 'ok'
          : engine.configured ? 'warn' : 'idle'
      return h(SettingsCard, {
        title: engine?.configured ? '编辑合成引擎' : '接入合成引擎',
        description: '可接入一个 HTTP 服务或本地命令。保存后，在「语音合成」按名称选择。',
        badge: engine ? h(StatusBadge, { tone }, statusLabel) : null,
      },
        engine
          ? h('div', null,
              engine.configured ? aboutRow('默认模型', engine.defaultModel || '由服务选择') : null,
              engine.models?.length ? aboutRow('可用模型', engine.models.join('、')) : null,
              engine.configFile && !inline ? aboutRow('配置文件', engine.configFile) : null,
              inline ? h('p', { style: styles.hint }, '当前引擎由插件的 tts 内联配置管理。请在插件配置中编辑。') : null,
              engine.message ? h('p', { style: styles.hint, role: 'status' }, engine.message) : null,
              engine.remote ? h('p', { style: styles.hint }, '合成文本会发送到配置的远程语音服务。') : null,
              !inline ? h('form', { onSubmit: (event) => void submit(event) },
                field('label', '引擎名称', { maxLength: 40, placeholder: '例如 CosyVoice，留空时自动识别' }),
                h('label', { style: styles.settingsField }, '接入方式',
                  h('select', {
                    style: styles.select, disabled, value: form.mode, 'aria-label': '接入方式',
                    onChange: (event) => setField('mode', event.target.value),
                  },
                    h('option', { value: 'http' }, 'HTTP 语音服务'),
                    h('option', { value: 'command' }, '本地命令行'),
                  ),
                ),
                http
                  ? h('div', null,
                      field('baseUrl', '服务地址', { type: 'url', placeholder: 'http://127.0.0.1:8000' }),
                      field('apiKey', 'API Key（可选）', {
                        type: 'password', autoComplete: 'new-password',
                        placeholder: apiKeySet ? '已设置，留空保留' : '填写服务的 API Key',
                        disabled: disabled || Boolean(apiKeySet && form.clearApiKey),
                      }),
                      apiKeySet ? checkbox('clearApiKey', '清除已保存的 API Key') : null,
                    )
                  : h('div', null,
                      field('command', '可执行文件或命令', { placeholder: 'python' }),
                      field('argsText', '命令参数（每行一个）', { rows: 2, placeholder: 'D:\\tools\\tts-bridge.py' }, 'textarea'),
                    ),
                field('model', '默认模型', { list: modelOptionsId, placeholder: '留空时自动选择' }),
                h('datalist', { id: modelOptionsId },
                  (engine.models || []).map((id) => h('option', { key: id, value: id })),
                ),
                field('modelsText', '补充模型 ID（每行一个）', { rows: 2, placeholder: '留空时使用服务提供的模型' }, 'textarea'),
                field('voicesText', '预置音色 ID（每行一个）', { rows: 2, placeholder: http ? '例如 alloy，填写服务支持的音色' : '留空时使用桥接进程提供的音色' }, 'textarea'),
                http ? h('details', { style: { marginTop: 8 } },
                  h('summary', { style: styles.muted }, '检测选项'),
                  field('healthPath', '自定义检测路径', { placeholder: '默认检测 /v1/models' }),
                  checkbox('skipProbe', '跳过连接检测'),
                ) : null,
                h('div', { style: styles.buttonRow },
                  h('button', {
                    type: 'submit', disabled: disabled || missingAddress,
                    style: { ...styles.primaryButton, ...(disabled || missingAddress ? styles.disabled : {}) },
                  }, busy === 'save' ? '保存中…' : '保存并检测'),
                  engine.configured && !values.skipProbe ? h('button', {
                    type: 'button', style: styles.button, disabled, onClick: onCheck,
                  }, busy === 'check' ? '检测中…' : '重新检测') : null,
                  engine.source === 'file' ? h('button', {
                    type: 'button', style: styles.ghostButton, disabled, onClick: () => void onSave({ reset: true }),
                  }, busy === 'reset' ? '清除中…' : '清除配置') : null,
                ),
              ) : h('div', { style: styles.buttonRow },
                h('button', { type: 'button', style: styles.button, disabled, onClick: onCheck }, busy === 'check' ? '检测中…' : '重新检测'),
              ),
            )
          : h('p', { style: styles.hint }, '正在读取合成引擎状态…'),
      )
    }

    function CacheRootRow({ item }) {
      return h('div', { style: styles.cacheRow },
        h('div', { style: styles.cacheMain },
          h('span', { style: styles.cacheLabel }, item.label),
          h('span', { style: styles.cachePath, title: item.path }, item.path),
        ),
        h('span', { style: styles.cacheSize },
          item.exists
            ? `${formatBytes(item.bytes)}${item.truncated ? '+' : ''} · ${item.entries} 项`
            : '尚无缓存',
        ),
      )
    }

    function DataDirectorySettings(props) {
      const {
        settings, busy, pathEditing, pathDraft, setPathDraft, setPathEditing,
        onPick, onSave, onReset,
      } = props
      const effective = settings?.effective || null
      const canPick = settings?.picker === 'native'
      const disabled = Boolean(busy)

      if (settings?.unavailable) {
        return h(SettingsCard, {
          title: '数据目录',
          description: '当前运行的 DSH 还没有加载新版插件的目录接口。完全退出并重新启动 DSH Desktop 后，这里可以选择固定目录；在此之前，录音仍保存在默认位置。',
        })
      }

      return h('div', null,
        h(SettingsCard, {
          title: '工作台资料库',
          description: '所有会话共用此目录。切换目录后，原有录音、转写和合成历史会留在原处。',
          badge: h(StatusBadge, { tone: effective?.custom ? 'ok' : 'idle' }, sourceLabelOf(effective?.source)),
        },
          h('div', { style: styles.pathBox },
            h('span', { style: styles.pathText }, effective?.path || '正在读取…'),
          ),
          h('div', { style: styles.buttonRow },
            canPick
              ? h('button', {
                  type: 'button', style: { ...styles.button, ...(disabled ? styles.disabled : {}) },
                  disabled, onClick: onPick,
                }, busy === 'pick' ? '等待选择…' : '选择目录…')
              : null,
            h('button', {
              type: 'button', style: styles.button, disabled,
              onClick: () => setPathEditing(!pathEditing),
            }, pathEditing ? '取消输入' : '输入路径'),
            h('button', {
              type: 'button', style: { ...styles.ghostButton, ...(disabled || !effective?.custom ? styles.disabled : {}) },
              disabled: disabled || !effective?.custom, onClick: onReset,
            }, busy === 'save' ? '保存中…' : '恢复默认'),
          ),
          pathEditing
            ? h('div', { style: styles.inputRow },
                h('input', {
                  style: styles.input, value: pathDraft, placeholder: '例如 D:\\录音归档',
                  onChange: (event) => setPathDraft(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') onSave(pathDraft) },
                }),
                h('button', {
                  type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) },
                  disabled, onClick: () => onSave(pathDraft),
                }, '保存'),
              )
            : null,
          !canPick && settings
            ? h('p', { style: styles.hint }, '当前环境没有可用的系统目录选择框，请手动输入路径。')
            : null,
        ),
      )
    }

    function ModelStorageSettings({ storage, busy, canPick, asrStatus, onPick, onSave, onMigrate, onRefresh }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [moveOnSave, setMoveOnSave] = useState(false)
      const disabled = Boolean(busy)
      const roots = Array.isArray(storage?.roots) ? storage.roots : []
      const pending = (Array.isArray(storage?.legacy) ? storage.legacy : [])
        .filter((item) => item.exists && item.entries > 0)
      const custom = Boolean(storage?.modelDir)
      const bridgeLoaded = asrStatus?.mode === 'http' && (asrStatus?.engines || []).some((item) => !item.managed && item.loaded)
      const bridgeMismatch = Boolean(asrStatus?.mode === 'http' && asrStatus?.available && custom && (asrStatus?.bridgeModelDir || '') !== storage?.modelDir)

      if (storage?.unavailable) {
        return h(SettingsCard, {
          title: '模型目录',
          description: '当前运行的 DSH 还没有加载模型目录接口。重启 DSH 后可以在这里自定义模型存放位置，并迁移已经下载的模型。',
        })
      }

      const origins = []
      for (const item of pending) {
        let group = origins.find((entry) => entry.origin === item.origin)
        if (!group) {
          group = { origin: item.origin, label: item.originLabel || '其他位置', items: [] }
          origins.push(group)
        }
        group.items.push(item)
      }

      const apply = (value) => {
        setEditing(false)
        setDraft('')
        onSave(value, moveOnSave)
      }

      return h('div', null,
        h(SettingsCard, {
          title: '模型目录',
          description: '配置提示词会建议 AI 在自定义目录的 RealVoice 子目录准备新模型。更改位置不会移动已接入的引擎。',
          badge: h(StatusBadge, { tone: custom ? 'ok' : 'idle' }, custom ? '自定义目录' : '默认缓存'),
        },
          h('div', { style: styles.pathBox },
            h('span', { style: styles.pathText },
              !storage ? '正在读取…' : (storage.modelDir || '默认缓存目录（跟随当前用户）')),
          ),
          roots.length
            ? h('div', { style: { marginTop: 8 } }, roots.map((item) => h(CacheRootRow, { key: item.key, item })))
            : h('p', { style: styles.hint }, '正在读取模型缓存…'),
          h('div', { style: styles.buttonRow },
            canPick
              ? h('button', {
                  type: 'button', style: { ...styles.button, ...(disabled ? styles.disabled : {}) },
                  disabled, onClick: () => onPick(moveOnSave),
                }, busy === 'pick' ? '等待选择…' : '选择目录…')
              : null,
            h('button', {
              type: 'button', style: styles.button, disabled,
              onClick: () => setEditing(!editing),
            }, editing ? '取消输入' : '输入路径'),
            h('button', {
              type: 'button', style: { ...styles.ghostButton, ...(disabled || !custom ? styles.disabled : {}) },
              disabled: disabled || !custom, onClick: () => apply(''),
            }, busy === 'save' ? '保存中…' : '恢复默认'),
            h('button', {
              type: 'button', style: { ...styles.ghostButton, ...(disabled ? styles.disabled : {}) },
              disabled, onClick: onRefresh,
            }, '刷新'),
          ),
          editing
            ? h('div', { style: styles.inputRow },
                h('input', {
                  style: styles.input, value: draft, placeholder: '例如 D:\\models',
                  onChange: (event) => setDraft(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') apply(draft) },
                }),
                h('button', {
                  type: 'button', style: { ...styles.primaryButton, ...(disabled || !draft.trim() ? styles.disabled : {}) },
                  disabled: disabled || !draft.trim(), onClick: () => apply(draft),
                }, '保存'),
              )
            : null,
          h('label', { style: { ...styles.row, ...styles.hint, marginTop: 8, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox', checked: moveOnSave, disabled,
              onChange: (event) => setMoveOnSave(event.target.checked),
            }),
            '保存时迁移 ModelScope 和 Hugging Face 缓存',
          ),
          bridgeLoaded
            ? h('div', { style: styles.noticeCard },
                'HTTP 常驻服务已把模型加载进内存。迁移前请先停止 asr_server.py，避免模型文件被占用。')
            : null,
          bridgeMismatch
            ? h('div', { style: styles.noticeCard },
                `常驻服务仍在使用 ${asrStatus?.bridgeModelDir || '默认缓存目录'}，重启 asr_server.py 后才会改用新目录。`)
            : null,
          storage?.file
            ? h('p', { style: styles.hint }, `配置保存在 ${storage.file}`)
            : null,
        ),
        origins.map((group) => h(SettingsCard, {
          key: group.origin || 'default',
          title: `${group.label}还有模型`,
          description: '迁移到当前目录后，引擎会直接使用这些模型，不需要重新下载。已存在的同名目录会保留。',
        },
          group.items.map((item) => h(CacheRootRow, { key: item.key, item })),
          h('div', { style: { marginTop: 8 } },
            h('button', {
              type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) },
              disabled, onClick: () => onMigrate(group.origin),
            }, busy === 'migrate' ? '迁移中…' : '迁移到当前目录'),
          ),
        )),
      )
    }

    function useGlobalProfile() {
      const [voice, state] = useConversation()
      const [error, setError] = useState('')
      useEffect(() => {
        let live = true
        void voice.profile().catch(err => { if (live) setError(err.message) })
        return () => { live = false }
      }, [voice])
      return { voice, settings: state.profile?.settings, error, setError }
    }

    function PrivacySettings() {
      const { voice, settings, error, setError } = useGlobalProfile()
      const [busy, setBusy] = useState('')
      async function revoke(flag) {
        setBusy(flag)
        setError('')
        try { await voice.profile({ revision: settings.revision, [flag]: false }) }
        catch (err) { setError(err.message); await voice.profile().catch(() => {}) }
        finally { setBusy('') }
      }
      return h(React.Fragment, null,
        h(SettingsCard, {
          title: 'DeepSeek 云端语音',
          description: '语音对话、工作台和会话工具共用发送确认。首次发送时询问，撤回会取消相关云端任务。DSH 原生按钮沿用宿主设置。',
        },
          error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null,
          !settings ? error ? null : h('div', { style: styles.muted }, '正在读取授权状态…')
            : Object.values(cloudTransfers).map(({ flag, tab, content, purpose }) =>
              h('div', { key: flag, style: { ...styles.buttonRow, flexWrap: 'wrap', paddingTop: 10, borderTop: '1px solid ' + LINE } },
                h('div', { style: { flex: '1 1 145px' } },
                  h('strong', null, tab),
                  h('div', { style: styles.fieldHint }, purpose),
                ),
                h(StatusBadge, { tone: settings[flag] ? 'ok' : 'idle' }, settings[flag] ? '已确认' : '未确认'),
                settings[flag] ? h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: () => revoke(flag) },
                  busy === flag ? '撤回中…' : '撤回' + content + '发送确认') : null,
              )),
        ),
        h(SettingsCard, { title: '资料与自定义服务',
          description: '聊天附件只能从来源会话导入。导入后，录音和转写可在共享资料库中访问。自定义远程引擎会收到相应的音频或文字，请仅使用可信服务。',
        }),
      )
    }

    function LocalAsrSettings({ onSaved }) {
      const { voice, settings, error, setError } = useGlobalProfile()
      const [busy, setBusy] = useState(false)
      const [port, setPort] = useState('')
      const [model, setModel] = useState('')
      useEffect(() => {
        setPort(String(settings?.localAsrPort || ''))
        setModel(settings?.localAsrModel || '')
      }, [settings?.localAsrPort, settings?.localAsrModel])
      const configured = Boolean(settings?.localAsrModel)
      const saved = configured && settings.localAsrPort === Number(port) && settings.localAsrModel === model.trim()
      const validPort = /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535
      async function save(clear) {
        setBusy(true)
        setError('')
        try {
          const patch = clear ? { localAsrModel: '' } : { localAsrPort: Number(port), localAsrModel: model.trim() }
          await voice.profile({ revision: settings.revision, ...patch }, null)
          await onSaved?.()
        } catch (e) { setError(e.message); await voice.profile().catch(() => {}) }
        finally { setBusy(false) }
      }
      const field = (label, value, change, props) => h('label', { style: { ...styles.field, minWidth: 0 } },
        h('span', { style: styles.fieldLabel }, label),
        h('input', { 'aria-label': label, value, disabled: busy || !settings, onChange: e => change(e.target.value), ...props,
          style: { ...styles.input, width: '100%', minWidth: 0, boxSizing: 'border-box' } }))
      return h('div', { style: { marginTop: 8 } },
        h('div', { style: { ...styles.fieldHint, overflowWrap: 'anywhere' } },
          '请先启动兼容 OpenAI 的转写服务。仅连接 127.0.0.1 的 /v1/audio/transcriptions。'),
        h('div', { style: voiceGrid },
          field('转写服务端口', port, setPort, { inputMode: 'numeric', maxLength: 5, placeholder: '8129' }),
          field('转写模型名称', model, setModel, { maxLength: 120, placeholder: 'whisper-base' })),
        port && !validPort ? h('div', { role: 'alert', style: styles.inlineError }, '端口应为 1 至 65535 的整数。') : null,
        h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', marginTop: 6 } },
          h('button', { type: 'button', style: styles.button, disabled: busy || !settings || !validPort || !model.trim() || saved,
            onClick: () => save(false) }, '保存转写服务'),
          configured ? h('button', { type: 'button', style: styles.linkButton, disabled: busy,
            onClick: () => save(true) }, '清除配置') : null),
        saved ? h('div', { role: 'status', style: styles.fieldHint }, '已保存。选择本机转写服务后，开始转写或听写时才会连接。') : null,
        error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null)
    }

    function UnderstandingSettings({ version, models = [] }) {
      const { voice, settings, error, setError } = useGlobalProfile()
      const [analysis, setAnalysis] = useState(null)
      const [busy, setBusy] = useState(false)
      const [port, setPort] = useState('')
      const [model, setModel] = useState('')
      useEffect(() => {
        const controller = new AbortController()
        request('/voice/understanding', { signal: controller.signal })
          .then(body => { if (!controller.signal.aborted) setAnalysis(body.analysis) })
          .catch(e => { if (!controller.signal.aborted) setError(e.message) })
        return () => controller.abort()
      }, [settings?.revision, version])
      useEffect(() => {
        setPort(String(settings?.localAudioPort || 8080))
        setModel(settings?.localAudioModel || 'local-audio')
      }, [settings?.localAudioPort, settings?.localAudioModel])
      const provider = settings?.understanding || 'off'
      const memory = analysis?.memory
      const variants = analysis?.variants || []
      const memorySelect = (label, key, choices) => h(VoiceSelect, {
        label, value: settings[key], disabled: busy || (key === 'gemmaReserveMiB' && !settings.gemmaVramMiB),
        choices: choices.map(n => [n, n ? n + ' MiB' : '仅用 CPU']),
        onChange: value => save({ [key]: Number(value) }),
      })
      async function save(patch) {
        if (!settings) return
        setBusy(true)
        setError('')
        try { await voice.profile({ revision: settings.revision, ...patch }, null) }
        catch (e) { setError(e.message); await voice.profile().catch(() => {}) }
        finally { setBusy(false) }
      }
      const field = (label, value, change) => h('label', { style: { ...styles.field, minWidth: 0 } },
        h('span', { style: styles.fieldLabel }, label),
        h('input', { 'aria-label': label, value, disabled: busy, onChange: e => change(e.target.value),
          style: { ...styles.input, width: '100%', minWidth: 0, boxSizing: 'border-box' } }))
      return h(SettingsCard, { title: '原声理解' },
        h(VoiceSelect, { label: '原声理解', caption: '分析引擎', value: provider, disabled: busy || !settings,
          choices: [['off', '关闭 · 保留转写与测量'], ['gemma', 'Gemma 4 · 本机', !variants.length && provider !== 'gemma'],
            ...models.map(row => [row.id, row.name + (row.available ? '' : ' · 未配置'), !row.available && provider !== row.id]),
            ['local', '自定义本机音频服务']],
          onChange: understanding => save({ understanding }) }),
        (provider === 'gemma' || models.some(row => row.id === provider)) ? h('div', null,
          provider !== 'gemma' ? null : h(VoiceSelect, { label: 'Gemma 模型', value: settings.gemmaVariant, disabled: busy,
            choices: [...(analysis?.gemma ? [] : [[settings.gemmaVariant, '当前模型不可用', true]]),
              ...variants.map(row => [row.id, row.label])],
            onChange: gemmaVariant => save({ gemmaVariant }) }),
          h('div', { style: voiceGrid },
            memorySelect(provider === 'gemma' ? 'Gemma 显存预算' : '模型显存预算', 'gemmaVramMiB', [0, 1024, 1536, 2048, 3072, 4096, 6144, 8192]),
            memorySelect('预留显存', 'gemmaReserveMiB', [768, 1024, 1536, 2048, 3072, 4096])),
          h('div', { style: styles.fieldHint },
            provider !== 'gemma' ? analysis?.reason || '首次分析时载入，使用独立本机服务处理原声。' : analysis?.gemma ? '按启动时的可用显存分配。显存紧张时先检查系统内存，余量允许才切换到 CPU。加载后保持常驻。' : '请先配置本机 Gemma 模型和音频组件。',
            memory?.mode === 'auto' ? ' 本次预算 ' + memory.target + ' MiB。' :
              memory?.mode === 'cpu' ? ' 本次使用 CPU。' : ''),
          analysis?.loaded ? h('button', { type: 'button', style: styles.linkButton, disabled: busy, onClick: async () => {
            try { setAnalysis((await request('/voice/understanding', jsonPost({ action: 'release' }))).analysis) }
            catch (e) { setError(e.message) }
          } }, provider === 'gemma' ? '释放 Gemma' : '释放模型') : null,
        ) : null,
        provider === 'local' ? h('div', null,
          h('div', { style: styles.fieldHint }, '请先启动支持 WAV input_audio 的本机服务。仅连接 127.0.0.1 的 /v1/chat/completions。'),
          h('div', { style: voiceGrid }, field('本机服务端口', port, setPort), field('音频模型名称', model, setModel)),
          h('button', { type: 'button', style: styles.button, disabled: busy || !port || !model.trim(),
            onClick: () => save({ localAudioPort: Number(port), localAudioModel: model.trim() }) }, '保存本机引擎'),
          Number(port) === settings.localAudioPort && model === settings.localAudioModel
            ? h('span', { style: styles.fieldHint }, ' 已保存，分析时连接') : null,
        ) : null,
        h('div', { style: { ...styles.fieldHint, marginTop: 8 } },
          '可在「回听与校对」里分析所选片段。额外的本机模型可在 realvoice.json 配置。',
          analysis ? ' 说话人分段' + (analysis.speakers ? '已配置' : '未配置') + ' · 语义检索' + (analysis.semantic ? '已配置' : '未配置') : ''),
        error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null)
    }

    const featureNames = {
      read: '朗读', conversation: '对话', create: '语音合成',
      dictate: '听写', listen: '语音对话', transcribe: '录音转写', understanding: '原声理解',
    }

    const modelTabs = [
      { id: 'all', label: '全部' }, { id: 'asr', label: '语音识别' },
      { id: 'tts', label: '语音合成' }, { id: 'understanding', label: '原声理解' },
    ]

    function EngineManagement({ registry, target = {}, wide, ttsStatus, ttsBusy, onLoadTts, onSaveTts, onCheckTts,
      asrStatus, onEnginesChanged, onAsrSaved }) {
      const [tab, setTab] = useState(target.tab || 'all')
      const [editing, setEditing] = useState(Boolean(target.edit))
      const [state, setState] = useState(null)
      const [pending, setPending] = useState('')
      const [error, setError] = useState('')
      const [copy, setCopy] = useState(null)
      const [version, refresh] = useState(0)
      const endpoint = '/voice/setup'
      const [modelNotice, setModelNotice] = useState('')
      const scrollPane = useRef(null)
      const editor = useRef(null)
      useEffect(() => {
        const pane = scrollPane.current
        if (!pane) return
        pane.scrollTop = 0
        if (editing && tab === 'tts' && editor.current) {
          pane.scrollTop = editor.current.getBoundingClientRect().top - pane.getBoundingClientRect().top - 10
        }
      }, [tab, editing])
      async function manageMemory(release) {
        setPending('memory')
        setModelNotice('')
        setError('')
        try {
          const result = await request('/voice/models', release ? jsonPost({ action: 'release', model: 'idle' }) : undefined)
          const labels = { gemma: 'Gemma', nano: 'Nano', paraformer: 'Paraformer', v5turbo: 'V5 Turbo' }
          const names = ids => ids.map(id => labels[id] || state?.choices?.find(row => row.id === id)?.name || id).join('、')
          const size = value => value == null ? '未知' : (value / 1024).toFixed(1) + ' GiB'
          const { memory, models, released, skipped } = result
          const idle = Object.keys(models).filter(id => models[id] === 'ready')
          const working = Object.keys(models).filter(id => !['cold', 'ready'].includes(models[id]))
          const pressure = { normal: '余量充足', caution: '谨慎加载', low: '暂停后台扫描', critical: '暂缓模型任务', unknown: '内存读数不可用' }
          setModelNotice([
            release && (released.length ? '已释放 ' + names(released) : '没有可释放的闲置模型'),
            skipped.length > 0 && '已跳过忙碌模型 ' + names(skipped),
            !release && (idle.length ? '闲置 ' + names(idle) : '没有闲置模型'),
            !release && working.length > 0 && '使用中 ' + names(working),
            '可用内存 ' + size(memory.physicalMiB), memory.commitMiB != null && '提交余量 ' + size(memory.commitMiB),
            memory.reserveMiB != null && '系统预留 ' + memory.reserveMiB + ' MiB', pressure[memory.level],
            memory.waiting > 0 && '等待加载 ' + memory.waiting,
          ].filter(Boolean).join(' · '))
          recheck()
        } catch (err) { setError(err.message) }
        finally { setPending('') }
      }
      const engine = ttsStatus?.engine
      useEffect(() => { if (editing) void onLoadTts() }, [editing, onLoadTts])
      useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        let timer
        async function load() {
          try {
            const result = await request(endpoint, { signal })
            if (signal.aborted) return
            if (!result?.prompts) throw new Error('请重启 DSH 以加载新版模型管理。')
            setState(result)
            if (result.turbo?.phase === 'loading' || result.choices?.some(item => ['loading', 'busy'].includes(item.phase))) timer = setTimeout(load, 1800)
          } catch (err) { if (!signal.aborted) setError(err.message) }
        }
        void load()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [endpoint, version])
      function recheck() {
        setCopy(null)
        setError('')
        refresh(n => n + 1)
        onEnginesChanged?.()
      }
      async function toggle(id, loaded) {
        setPending(id)
        setError('')
        try {
          const target = id === 'v5turbo' ? '/voice/turbo' : endpoint
          await request(target, jsonPost({ id, action: loaded ? 'release' : 'prepare' }))
          recheck()
        } catch (err) { setError(err.message) }
        finally { setPending('') }
      }
      async function copyPrompt(id) {
        const text = state?.prompts?.[id]
        if (!text) return
        try {
          await navigator.clipboard.writeText(text)
          setCopy({ id })
        } catch {
          setCopy({ id, text })
        }
      }
      const audioRows = (state?.choices || []).filter(row => row.kind === 'understanding')
      const hardware = state?.hardware
      const gib = n => n == null ? '未知' : (n / 1024).toFixed(1) + ' GiB'
      function group(kind, title) {
        const rows = kind === 'understanding' ? audioRows.map(row => ({ ...row, extension: true, uses: [kind] })) : registry?.[kind] || []
        const configure = registry?.tts.some(item => item.id === 'configured') ? '编辑合成引擎' : '接入合成引擎'
        return h(SettingsCard, { title, badge: kind === 'tts' ? h('button', {
          type: 'button', style: styles.linkButton, disabled: !!ttsBusy, onClick: () => {
            if (!editing) setTab('tts')
            setEditing(!editing)
          },
          'aria-expanded': editing,
        }, editing ? '收起配置' : configure) : null },
          !registry ? h('div', { style: styles.muted }, '正在读取引擎…') : null,
          rows.map(row => {
            const v5 = row.id === 'v5turbo'
            const extra = state?.choices?.find(item => item.id === row.id)
            const setup = v5 || row.funasr || row.extension
            const asr = row.funasr && asrStatus?.engines?.find(item => item.id === row.id)
            const available = v5 ? state?.v5Available : extra?.available ?? asr?.available
            const loaded = v5 ? state?.turbo?.phase === 'ready' : extra?.loaded ?? asr?.loaded
            const loading = pending === row.id || ['busy', 'loading'].includes(extra?.phase) || (v5 && state?.turbo?.phase === 'loading')
            const control = (available || loaded) && (v5 || asr?.managed || extra)
            const device = v5 ? state?.turbo?.device : extra?.device || asr?.device
            const deviceLabel = device === 'auto' ? '自动选择 GPU / CPU' : device === 'cpu' ? 'CPU' : device === 'cuda' ? 'GPU' : ''
            const label = loading ? '处理中…' : loaded ? '释放模型' : '预热'
            const status = available ? loaded ? '已加载' : '可用' : available == null ? '检测中' : row.configured || extra?.configured ? '未就绪' : '未配置'
            const origin = row.cloud ? '跟随 DSH' : row.remote ? '远程' : row.id === 'sensevoice' ? '内置' : '本机'
            const copied = copy?.id === row.id
            const disabled = !state?.prompts?.[row.id]
            const focused = target.tab === kind && target.id === row.id
            return h('div', { key: row.id, 'data-engine': row.id, 'aria-current': focused ? 'true' : undefined,
              style: { borderTop: '1px solid ' + LINE, padding: '11px 0',
                ...(focused ? { paddingLeft: 10, borderLeft: '3px solid ' + BRAND, background: 'color-mix(in srgb, ' + BRAND + ' 5%, transparent)' } : {}) } },
              h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
                h('div', { style: { flex: '1 1 140px', minWidth: 0 } },
                  h('div', { style: styles.fieldLabel }, row.name,
                    extra?.recommended ? h('span', { style: { ...styles.chip, color: SUCCESS, background: SUCCESS_BG, marginLeft: 6 } }, '硬件推荐') : null),
                  h('div', { style: styles.fieldHint }, row.uses.map(use => featureNames[use]).join(' · '),
                    deviceLabel ? ' · ' + deviceLabel : ''),
                ),
                h(StatusBadge, { tone: setup ? available ? 'ok' : 'idle' : row.cloud || row.remote ? 'warn' : 'ok' },
                  setup ? status : origin),
                control ? h('button', {
                  type: 'button', style: styles.button, disabled: !!pending || loading,
                  'aria-label': label + ' · ' + row.name, onClick: () => void toggle(row.id, loaded),
                }, label) : null,
                setup ? h('button', {
                  type: 'button', disabled, 'aria-label': '复制配置提示词 · ' + row.name,
                  style: { ...(available ? styles.button : styles.primaryButton), ...(disabled ? styles.disabled : {}) },
                  onClick: () => void copyPrompt(row.id),
                }, '复制配置提示词') : null,
              ),
              extra ? h('div', { style: { ...styles.fieldHint, marginTop: 5 } },
                [extra.framework, extra.description, extra.loaded ? '' : '启动需可用内存 ' + gib(extra.requiredMiB),
                  extra.requiredVramMiB ? '可用显存 ' + gib(extra.requiredVramMiB) : '', extra.fitReason,
                  extra.configured && extra.reason].filter(Boolean).join(' · ')) : null,
              row.id === 'local-asr' ? h(LocalAsrSettings, { onSaved: onAsrSaved }) : null,
              copied && !copy.text ? h('div', { role: 'status', style: { ...styles.fieldHint, marginTop: 6 } },
                row.name + ' 提示词已复制，请粘贴给能操作本机的 AI。') : null,
              copied && copy.text ? h('div', { style: { marginTop: 6 } },
                h('div', { role: 'status', style: styles.fieldHint }, '无法访问剪贴板，请选中下方提示词手动复制。'),
                h('textarea', { 'aria-label': row.name + ' 配置提示词', rows: 6, readOnly: true, autoFocus: true,
                  value: copy.text, style: styles.ttsTextarea, onFocus: event => event.target.select() })) : null,
            )
          }),
        )
      }
      const all = tab === 'all'
      return h(React.Fragment, null,
        h(PageTabs, { label: '模型管理', items: modelTabs, active: tab, onChange: setTab }),
        h('div', { style: styles.settingsBody, role: 'tabpanel', 'aria-label': modelTabs.find(item => item.id === tab).label + '模型',
          ref: scrollPane },
          h('div', { style: { ...styles.buttonRow, margin: '2px 0 12px' } },
            h('div', { style: { ...styles.fieldHint, flex: 1 } }, tab === 'understanding'
              ? '选择分析原声时使用的本机模型或服务。'
              : '复制所需模型的提示词，交给能操作本机的 AI。配置完成后重新检测。'),
            h('button', { type: 'button', style: styles.button, onClick: recheck }, '重新检测')),
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
          all ? h(SettingsCard, { title: '本机模型与内存' },
            hardware ? h('div', { style: { ...styles.fieldLabel, marginBottom: 6 } },
              [hardware.platform + ' · ' + hardware.arch, hardware.threads + ' 线程', '可用内存 ' + gib(hardware.availableMiB),
                '可用显存 ' + gib(hardware.vramMiB)].join(' · ')) : null,
            h('div', { style: styles.fieldHint }, '按当前可用资源估算扩展模型的适配性，优先已配置的模型。推荐不会自动切换、下载或加载模型。已加载模型可手动释放。'),
            h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', marginTop: 8 } },
              h('button', { type: 'button', style: styles.button, disabled: !!pending, onClick: () => manageMemory(false) }, '查看内存与模型'),
              h('button', { type: 'button', style: styles.button, disabled: !!pending, onClick: () => manageMemory(true) }, '释放闲置模型')),
            modelNotice ? h('div', { role: 'status', style: { ...styles.fieldHint, marginTop: 8 } }, modelNotice) : null) : null,
          h('div', { style: all && wide ? twoColumns : undefined },
            all || tab === 'asr' ? group('asr', '语音识别') : null,
            all || tab === 'tts' ? group('tts', '语音合成') : null,
          ),
          editing ? h('div', { ref: editor, hidden: !all && tab !== 'tts' },
            h(TtsEngineSettings, {
              key: JSON.stringify(engine?.values || null), engine, busy: ttsBusy, onSave: onSaveTts, onCheck: onCheckTts,
            })) : null,
          all || tab === 'understanding' ? h(UnderstandingSettings, { version, models: audioRows }) : null,
          (all || tab === 'understanding') && audioRows.length ? group('understanding', '原声模型与运行环境') : null,
        ),
      )
    }

    function SettingsPane(props) {
      const {
        settings, busy, initialTab, pathEditing, pathDraft, setPathDraft, setPathEditing,
        onPick, onSave, onReset,
        modelStorage, modelBusy, onPickModelDir, onSaveModelDir, onMigrateModels, onRefreshModels,
        asrStatus,
      } = props
      const [tab, setTab] = useState(SETTINGS_TABS.some(item => item.id === initialTab) ? initialTab : 'storage')
      const canPick = settings?.picker === 'native'

      const content = tab === 'privacy'
        ? h(PrivacySettings)
        : tab === 'about'
          ? h(SettingsCard, { title: '关于' },
              aboutRow('版本', VERSION),
              aboutRow('工作台资料库', settings?.effective?.path || '…'),
              aboutRow('默认位置', settings?.defaultPath || '…'),
              aboutRow('导入上限', `${MAX_SIZE_LABEL} · ${MAX_DURATION_LABEL} · 16 kHz 单声道`),
              h('p', { style: styles.hint },
                '转写默认使用本地 SenseVoice，合成默认使用 GPT-SoVITS V5 Turbo。',
              ),
            )
          : h('div', null,
              h(DataDirectorySettings, {
                settings, busy, pathEditing, pathDraft, setPathDraft, setPathEditing,
                onPick, onSave, onReset,
              }),
              h(ModelStorageSettings, {
                storage: modelStorage, busy: modelBusy, canPick, asrStatus,
                onPick: onPickModelDir, onSave: onSaveModelDir, onMigrate: onMigrateModels, onRefresh: onRefreshModels,
              }),
            )

      return h(React.Fragment, null,
        h(PageTabs, { label: '设置', items: SETTINGS_TABS, active: tab, onChange: setTab }),
        h('div', { key: tab, style: styles.settingsBody, role: 'tabpanel', 'aria-label': SETTINGS_TABS.find(item => item.id === tab).label },
          content,
        ),
      )
    }

    function aboutRow(label, value, title) {
      return h('div', { style: styles.aboutRow },
        h('span', null, label),
        h('span', { style: { ...styles.muted, textAlign: 'right', overflowWrap: 'anywhere', maxWidth: '68%' }, title }, value),
      )
    }

    // ---------------------------------------------------------------------
    // Transcript

    const reviewTabs = [
      { id: 'transcript', label: '转写与校对' },
      { id: 'analysis', label: '原声分析与检索' },
      { id: 'level', label: '音量与停顿' },
    ]

    function ReviewPane(props) {
      const { review, onReview, recordingId, sessionId, transcript, seekTo, activeMs, durationMs } = props
      const tab = review.tab || 'transcript'
      // Open analysis on demand, then keep results and in-flight requests while
      // the user checks a timestamp against the transcript of this recording.
      const [openedAnalysis, setOpenedAnalysis] = useState(tab === 'analysis')
      function select(id) {
        if (id === 'analysis') setOpenedAnalysis(true)
        onReview({ tab: id })
      }
      return h(React.Fragment, null,
        h(PageTabs, { label: '录音详情', items: reviewTabs, active: tab, onChange: select }),
        h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '转写与校对', hidden: tab !== 'transcript' },
          h(TranscriptPane, props)),
        openedAnalysis ? h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '原声分析与检索', hidden: tab !== 'analysis' },
          h(RecordingAnalysis, {
            key: [transcript?.revision, transcript?.textRevision].join(':'),
            recordingId, sessionId, activeMs, durationMs, seekTo, configure: props.onConfigureAnalysis, review, onReview,
          })) : null,
        tab === 'level' ? h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '音量与停顿' },
          h(AudioInsights, { recordingId, revision: transcript?.textRevision, seekTo })) : null,
      )
    }

    function AudioInsights({ recordingId, revision, seekTo }) {
      const [report, setReport] = useState(null)
      const [error, setError] = useState('')
      useEffect(() => {
        if (!recordingId) return
        const abort = new AbortController()
        setReport(null)
        setError('')
        request('/voice/analysis?id=' + encodeURIComponent(recordingId), { signal: abort.signal })
          .then(body => { if (!abort.signal.aborted) setReport(body) })
          .catch(err => { if (!abort.signal.aborted) setError(err.message) })
        return () => abort.abort()
      }, [recordingId, revision])
      const db = x => x == null ? '静音' : x + ' dBFS'
      const jump = (ms, label) => h('button', {
        key: ms + label, type: 'button', style: styles.button, onClick: () => seekTo(ms),
      }, label)
      return h('div', { style: { padding: '6px 2px', borderBottom: `1px solid ${LINE}` } },
        !report ? h('span', { style: error ? styles.inlineError : styles.muted }, error || '本机分析中…')
          : h('div', { style: { fontSize: 11, lineHeight: 1.9 } },
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '1px 12px' } }, [
                '平均 ' + db(report.rmsDb), '峰值 ' + db(report.peakDb),
                '低电平 ' + report.quietPercent + '%', '近满幅 ' + report.nearClipPercent + '%',
                report.charactersPerMinute != null ? '约 ' + report.charactersPerMinute + ' 字/分' : '',
              ].filter(Boolean).map(label => h('span', { key: label, style: { whiteSpace: 'nowrap' } }, label))),
              h('div', { style: styles.fieldHint }, '以 ' + report.floorDb + ' dBFS 为界，有 ' + report.pauseCount + ' 段低电平持续至少 0.7 秒。点击可从稍早处回听。'),
              h('div', { style: styles.buttonRow },
                report.peakDb != null ? jump(Math.max(0, report.peakAtMs - 500), '峰值 ' + formatClock(report.peakAtMs / 1000)) : null,
                report.pauses.map(p => jump(Math.max(0, p.startMs - 450), formatClock(p.startMs / 1000) + ' · 停 ' + (p.durationMs / 1000).toFixed(1) + ' 秒')),
              ),
              report.nearClipPercent > 0.2 || report.quietPercent > 85
                ? h('div', { style: styles.noticeCard }, report.quietPercent > 85 ? '录音里有较长的低电平段，请先核对有效内容。' : '较多样本接近满幅，建议回听峰值附近是否失真。')
                : null,
            ),
      )
    }

    const evidenceSources = {
      speakers: '发言', transcript: '转写', dsp: '测量', ced: '分类候选', model: '初听', review: '复听', video: '画面',
    }
    const checkStates = {
      confirmed: '复听有对应标记', unresolved: '复听仍有分歧', failed: '复听失败',
      rejected: '与数字静音矛盾', 'not-reviewed': '待核实',
    }
    function SceneResults({ scene, understanding, cue, label }) {
      const [filter, setFilter] = useState('all')
      const rows = scene.timeline.filter(row => filter === 'all' || row.source === filter)
      const span = row => label(row.startMs) + ' – ' + label(row.endMs)
      const reviews = understanding?.reviews || []
      const duration = Math.max(1, scene.endMs - scene.startMs)
      const pct = ms => (100 * (ms - scene.startMs) / duration) + '%'
      const bands = [
        ['发言', LINK, scene.timeline.filter(r => r.source === 'speakers' && r.kind === 'speech')],
        ['声音', SUCCESS, scene.timeline.filter(r => r.source === 'dsp' && ['burst', 'tone'].includes(r.kind))],
        ['复听', MUTED, reviews],
      ]
      return h('section', { 'aria-label': '场景分析', style: { fontSize: 12, lineHeight: 1.6, marginTop: 8, overflowWrap: 'anywhere' } },
        h('div', { style: { ...styles.card, padding: 10 } },
          h('strong', null, '场景与时间关系'),
          h('div', { style: { margin: '4px 0 8px' } }, scene.summary),
          bands.map(([name, color, data]) => data.length ? h('div', { key: name,
            style: { display: 'flex', alignItems: 'center', gap: 10, color: MUTED } },
            name,
            h('div', { style: { flex: 1, position: 'relative', height: 8, borderRadius: 3, background: SOFT, overflow: 'hidden' } },
              data.map((row, i) => h('div', { key: i, title: span(row) + ' ' + (row.text || row.reason),
                style: { position: 'absolute', height: '100%', borderRadius: 3, background: color, minWidth: 2,
                  left: pct(row.startMs), width: (100 * (row.endMs - row.startMs) / duration) + '%' } }))),
          ) : null),
          h('div', { style: { display: 'flex', marginLeft: 34, justifyContent: 'space-between', color: MUTED, fontVariantNumeric: 'tabular-nums' } },
            h('span', null, label(scene.startMs)), h('span', null, label(scene.endMs))),
          scene.relations.length ? h('details', { style: { marginTop: 6 } },
            h('summary', { style: { cursor: 'pointer' } }, '发言前后 · ' + scene.relations.length),
            scene.relations.map((r, i) => h('div', { key: i, style: { marginTop: 5 } },
              r.before.text ? h('div', null, '之前 · ' + r.before.text) : null,
              cue(r.startMs, r.text, 'gap-' + i),
              r.labels.length ? h('div', { style: styles.fieldHint }, '同一时间窗口的分类候选 · ' + r.labels.join(' / ')) : null,
              r.after.text ? h('div', null, '之后 · ' + r.after.text) : null))) : null),
        scene.conflicts.length ? h('div', { style: { marginTop: 8, padding: '8px 10px', borderRadius: 8, background: WARN_BG, color: WARN_INK } },
          h('strong', null, '证据差异 · ' + scene.conflicts.length),
          scene.conflicts.map((row, i) => cue(row.startMs, label(row.startMs) + '  ' + row.text + ' · ' + checkStates[row.status], 'check-' + i)),
          '模型描述仅供参考，可点击时间回听核对。') : null,
        reviews.map((row, i) => h('div', { key: i, style: { marginTop: 6 } },
          cue(row.startMs, '自动复听 ' + (i + 1) + ' · ' + span(row), 'review-' + i),
          h('div', { style: styles.fieldHint }, row.reason + (row.failed ? ' · ' + row.error : '')))),
        h('details', { open: true, style: { marginTop: 8 } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '事件时间轴 · ' + scene.timeline.length),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0' } },
            h('select', { 'aria-label': '筛选证据来源', value: filter, onChange: e => setFilter(e.target.value), style: styles.select },
              h('option', { value: 'all' }, '全部来源'),
              Object.entries(evidenceSources).filter(([key]) => scene.timeline.some(row => row.source === key))
                .map(([key, name]) => h('option', { key, value: key }, name))),
            h('span', { style: styles.fieldHint }, '点击条目回听')),
          h('div', { style: { maxHeight: 210, overflowY: 'auto' } },
            rows.map((row, i) => cue(row.startMs, span(row) + '  ' + evidenceSources[row.source] + ' · ' + row.text, 'time-' + i))),
          scene.truncated ? h('div', { style: styles.fieldHint }, '部分证据未展开，请缩短片段查看。') : null))
    }

    function ListeningResults({ understanding, speakers, cue, label, scene }) {
      const listening = (item, title) => item ? h('div', { style: { marginTop: 6, overflowWrap: 'anywhere' } },
        h('strong', { style: { fontSize: 12 } }, title + ' · ' + label(item.startMs) + ' – ' + label(item.endMs)),
        item.summary ? h('div', { style: { fontSize: 12, lineHeight: 1.65 } }, item.summary) : null,
        item.observations.map((row, i) => cue(row.startMs, label(row.startMs) + '  ' + row.text, title + i))) : null
      return h('div', null,
        scene ? h(SceneResults, { scene, understanding, cue, label }) : null,
        understanding ? h('details', { open: !scene?.conflicts.length, style: { marginTop: 8 } },
          h('summary', { style: { cursor: 'pointer', fontSize: 12, fontWeight: 600 } }, '原声模型描述 · ' + understanding.model),
          listening(understanding, '原声分析'),
          understanding.reviews.map((r, i) => r.failed ? null : h('div', { key: i }, listening(r, '复听 ' + (i + 1))))) : null,
        speakers && !scene ? h('details', { open: true, style: { marginTop: 6, maxHeight: 280, overflowY: 'auto' } },
          h('summary', { style: styles.fieldHint }, '发言 ' + speakers.turns.length + ' 段 · 编号仅限本片段'),
          speakers.overlaps.map((row, i) => cue(row.startMs, label(row.startMs) + '  可能重叠 · ' + row.speakers.join(' / '), 'overlap' + i)),
          speakers.turns.map((row, i) => cue(row.startMs, label(row.startMs) + ' – ' + label(row.endMs) + '  ' + row.speaker, 'turn' + i)),
        ) : null)
    }

    function RecordingMemory({ recordingId, path, available, query, stamp, cue, startMs, endMs }) {
      const [state, setState] = useState(null)
      const [options, setOptions] = useState({ ...available, stems: false })
      const [op, setOp] = useState('')
      const [error, setError] = useState('')
      const [kind, setKind] = useState('')
      const [page, setPage] = useState(null)
      const [sample, setSample] = useState('1')
      const [confirm, setConfirm] = useState('')
      const pending = useRef(null)
      const running = state?.status === 'running'
      const indexed = !!state?.completed
      const row = { ...styles.buttonRow, flexWrap: 'wrap', alignItems: 'center', marginTop: 5 }
      const hint = text => h('div', { style: styles.fieldHint }, text)
      const btn = (label, fn, disabled = false) => h('button', { type: 'button', style: styles.button,
        disabled: !!op || disabled, onClick: fn }, label)
      const names = { sound: '原声向量', clap: '声音描述', events: '事件分类', speakers: '匿名说话人',
        music: '节拍与变化', stems: '人声遮蔽（较慢）' }
      const phases = { empty: '尚未扫描', running: '扫描中', paused: '已暂停', interrupted: '已中断',
        cancelled: '已停止', done: '已完成', failed: '扫描失败' }
      const kinds = { '': '全部事件', tone: '稳定音调', burst: '短响', quiet: '低电平', tag: '声音分类', speaker: '说话人',
        overlap: '重叠讲话', music: '音乐区间', tempo: '节拍', change: '音乐变化', mask: '人声遮蔽' }
      async function send(operation, extra = {}) {
        pending.current?.abort()
        const controller = pending.current = new AbortController()
        setError('')
        setConfirm('')
        setOp(operation)
        try {
          const body = await request(path, jsonPost({ recordingId, action: 'archive', operation, ...extra }, controller.signal))
          if (controller.signal.aborted) return
          if (body.status) setState(body)
          if (operation === 'timeline' || extra.action) setPage(body)
          else if (['scan', 'clear'].includes(operation)) setPage(null)
          if (operation === 'progress' && body.options) setOptions(body.options)
        } catch (e) { if (!controller.signal.aborted) setError(e.message) }
        finally { if (!controller.signal.aborted) setOp('') }
      }
      useEffect(() => {
        send('progress')
        return () => pending.current?.abort()
      }, [recordingId, path])
      useEffect(() => {
        if (!running || op || error) return
        const timer = setTimeout(() => send('progress'), 2500)
        return () => clearTimeout(timer)
      }, [running, op, state, error])
      const list = (filter = kind, cursor = 0) => send('timeline', { kind: filter, cursor })
      const search = method => send(method, { action: 'search', query, method, ...(method === 'sound' ?
        { startMs, endMs: Math.min(endMs, startMs + Math.round(Number(sample) * 1000)) } : {}) })
      function result(r) {
        return h('div', { key: r.id ?? r.startMs },
          cue(r.startMs, stamp(r.startMs) + ' – ' + stamp(r.endMs) + '  ' + r.text, 'row'),
          r.beats?.length ? h('div', { style: row }, r.beats.map(t => cue(t, stamp(t), t))) : null,
          r.bandsDb ? hint('人声 ' + r.voiceDb + ' dBFS · 伴奏 ' + r.bedDb + ' dBFS · 频带差 ' +
            r.bandsDb.map(v => v ?? '—').join(' / ') + ' dB') : null)
      }
      const controls = Object.keys(names).filter(k => available[k])
      return h('section', { style: { marginTop: 8, borderTop: '1px solid ' + LINE, paddingTop: 8 } },
        h('strong', { style: { fontSize: 13 } }, '整段扫描与原声检索'),
        hint('每段 30 秒，重叠 3 秒。事件与向量保存在本机，关闭面板后继续扫描。'),
        state ? hint(phases[state.status] + (state.total ? ' · ' + state.completed + ' / ' + state.total +
          ' 段 · 已覆盖 ' + stamp(state.coveredMs) + ' · ' + state.eventCount + ' 个事件' : '')) : null,
        state?.total ? h('progress', { style: { width: '100%', height: 5 }, value: state.coveredMs, max: state.durationMs,
          'aria-label': '扫描进度' }) : null,
        !running && state ? h('details', { open: state.status === 'empty' || undefined },
          h('summary', { style: styles.fieldHint }, '扫描选项 · 修改后需重新扫描'),
          h('div', { style: row }, controls.map(k => h('label', { key: k, style: styles.fieldHint },
            h('input', { type: 'checkbox', checked: !!options[k], disabled: !!op,
              onChange: e => setOptions({ ...options, [k]: e.target.checked }) }), names[k]))),
          controls.length < 6 ? hint('未配置 ' + Object.keys(names).filter(k => !available[k]).map(k => names[k]).join('、') +
            '。仍可扫描音调和短响。') : null) : null,
        h('div', { style: row },
          running ? btn('暂停扫描', () => send('pause')) : null,
          running ? btn('停止扫描', () => send('cancel')) : null,
          ['paused', 'interrupted', 'cancelled', 'failed'].includes(state?.status) ?
            btn('继续扫描', () => send('resume')) : null,
          state?.status === 'empty' ? btn('开始整段扫描', () => send('scan', { options })) : null,
          !running && state && state.status !== 'empty' ? btn('重新扫描', () => setConfirm('scan')) : null,
          !running && state && state.status !== 'empty' ? btn('清除索引', () => setConfirm('clear')) : null,
          btn('刷新进度', () => send('progress'))),
        confirm ? h('div', { style: row }, hint('将删除现有索引，录音和转写保留。'),
          btn(confirm === 'clear' ? '确认清除' : '确认重建', () => send(confirm, { options, rebuild: true })),
          btn('返回', () => setConfirm(''))) : null,
        state?.message ? hint(state.message) : null,
        indexed ? h('div', { style: row },
          h('select', { style: styles.select, value: kind, 'aria-label': '事件类型', disabled: !!op,
            onChange: e => { setKind(e.target.value); list(e.target.value) } },
            Object.entries(kinds).map(([id, label]) => h('option', { key: id, value: id }, label))),
          btn('查看时间轴', () => list()), btn('查事件', () => search('events'), !query.trim())) : null,
        indexed && (state.options.sound || state.options.clap) ? h('div', { style: row },
          state.options.sound ? h('select', { 'aria-label': '原声样本时长', value: sample, style: styles.select,
            onChange: e => setSample(e.target.value) }, [0.5, 1, 2, 5].map(s => h('option', { key: s, value: String(s) }, s + ' 秒'))) : null,
          state.options.sound ? btn('以播放位置搜原声', () => search('sound')) : null,
          state.options.clap ? btn('按描述搜原声', () => search('clap'), !query.trim()) : null) : null,
        indexed && state.options.clap ? hint('在上方输入英文或常见中文声音词，例如「狗叫」「提示音」。相似度仅供回听筛选。') : null,
        available.stems ? h('div', { style: row },
          btn('分轨试听', () => send('preview', { action: 'stems', startMs, endMs: Math.min(endMs, startMs + 30000) }), running),
          hint('从播放位置起，最长 30 秒。')) : null,
        op && op !== 'progress' ? h('div', { role: 'status', style: row },
          hint(op === 'preview' ? '正在分离人声与伴奏…' : '正在处理…'),
          h('button', { type: 'button', style: styles.linkButton,
            onClick: () => { pending.current?.abort(); setOp(''); send('progress') } }, '停止等待')) : null,
        error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
        page?.vocals ? h('div', null, hint(stamp(page.startMs) + ' – ' + stamp(page.endMs)),
          [['vocals', '人声'], ['bed', '伴奏']].map(([id, title]) => {
            const src = 'data:audio/wav;base64,' + page[id]
            return h('div', { key: id }, h('a', { style: styles.linkButton, href: src, download: id + '.wav' }, '保存' + title),
              h('audio', { style: { width: '100%', height: 35 }, 'aria-label': title, controls: true, src }))
          })) : null,
        page?.hits ? h('div', { style: { marginTop: 6, maxHeight: 320, overflowY: 'auto' } },
          hint(page.scope + ' 本页 ' + page.hits.length + ' 项。'),
          page.hits.some(r => r.bandsDb) ? hint('100、300、1000、2000、4000、6000 Hz 分隔五个频带。正值表示伴奏较强，— 表示人声不足。风险为估计。') : null,
          page.hits.map(result),
          page.nextCursor != null ? btn('下一页事件', () => send('timeline', { kind: page.kind || '', query: page.query || '', cursor: page.nextCursor })) : null) : null)
    }

    function RecordingAnalysis({ recordingId, sessionId, durationMs, activeMs, seekTo, configure, review, onReview }) {
      const [status, setStatus] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const { query = '', duration = '30', relisten = true } = review
      const [result, setResult] = useState(null)
      const pending = useRef(null)
      const path = voicePath('understanding', sessionId)
      const startMs = Math.max(0, Math.min(Math.round(activeMs || 0), durationMs - 1))
      const endMs = Math.min(durationMs, startMs + Number(duration) * 1000)
      const stamp = ms => formatClock(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0')
      useEffect(() => {
        const controller = new AbortController()
        request(path, { signal: controller.signal }).then(body => {
          if (!controller.signal.aborted) setStatus(body.analysis)
        }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
        return () => { controller.abort(); pending.current?.abort() }
      }, [path])
      function cancel() {
        pending.current?.abort()
        setBusy(false)
      }
      async function run(options) {
        const controller = pending.current = new AbortController()
        setBusy(true)
        setResult(null)
        setError('')
        try {
          const data = await request(path, jsonPost({ recordingId, ...options }, controller.signal))
          if (!controller.signal.aborted) setResult(data)
        } catch (err) { if (!controller.signal.aborted) setError(err.message) }
        finally { if (!controller.signal.aborted) setBusy(false) }
      }
      const view = mode => run({ action: 'view', startMs, endMs, listen: mode === 'listen', scene: mode === 'scene', speakers: mode === 'speakers',
        question: query, relisten, revision: status.revision })
      const search = (method, cursor = 0) => run({ action: 'search', method, cursor, query })
      const cue = (ms, title, key) => h('button', { type: 'button', key, onClick: () => seekTo(ms),
        style: { ...styles.linkButton, display: 'block', fontSize: 12, textAlign: 'left', lineHeight: 1.7,
          whiteSpace: 'normal', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' } }, title)
      const action = (label, click, disabled) => h('button', { type: 'button', style: styles.button, disabled: busy || disabled, onClick: click }, label)
      return h('div', { style: { borderBottom: '1px solid ' + LINE, padding: '6px 2px' } },
        !status && !error ? h('div', { style: styles.muted }, '正在读取分析能力…') : null,
        status ? h('div', { style: { padding: '4px 0 8px' } },
          h('div', { style: { ...styles.buttonRow, alignItems: 'center', flexWrap: 'wrap' } },
            h('span', { style: styles.fieldHint }, '从播放位置 ' + stamp(startMs) + ' 分析'),
            h('select', { 'aria-label': '片段长度', style: styles.select, value: duration, disabled: busy, onChange: e => onReview({ duration: e.target.value }) },
              [5, 15, 30, 60].map(s => h('option', { key: s, value: String(s) }, s + ' 秒'))),
            h('button', { type: 'button', style: styles.linkButton, onClick: configure }, '配置引擎')),
          h('input', { style: { ...styles.input, width: '100%', boxSizing: 'border-box', margin: '6px 0' },
            'aria-label': '分析问题或检索词', maxLength: 240, value: query, disabled: busy,
            placeholder: '提问或查找，例如「哪里有两人同时说话」', onChange: e => { onReview({ query: e.target.value }); setResult(null) } }),
          h('div', { style: styles.fieldHint }, '综合测量、转写和可用的分类与分段。没有已保存转写时，在本机识别所选片段。'),
          status.configured ? h(VoiceToggle, { value: relisten, label: '自动复听核对', disabled: busy,
            hint: '根据证据差异或模型请求，最多复听两处，合计不超过 15 秒。',
            onChange: relisten => onReview({ relisten }) }) : h('div', { style: styles.fieldHint }, status.reason),
          h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', margin: '8px 0' } },
            status.configured ? action('本机原声分析', () => view('listen')) : null,
            action('本机证据分析', () => view('scene')),
            action('说话人分段', () => view('speakers'), !status.speakers),
            action('查关键词', () => search('keyword'), !query.trim()),
            action('按语义查找', () => search('semantic'), !status.semantic || !query.trim()),
            busy ? h('button', { type: 'button', style: styles.linkButton, onClick: cancel }, '取消分析') : null),
          !status.speakers || !status.semantic ? h('div', { style: styles.fieldHint },
            [!status.speakers && '说话人分段', !status.semantic && '语义检索'].filter(Boolean).join('、') + '需另配本机模型。') : null,
          busy ? h('span', { role: 'status', style: styles.fieldHint }, '正在分析…') : null,
          result?.hits ? h('div', null,
            h('div', { style: styles.fieldHint }, result.scope + ' 本页 ' + result.hits.length + ' 个结果。'),
            result.hits.map((row, i) => cue(row.startMs, stamp(row.startMs) + '  ' + row.text, 'result' + i)),
            result.nextCursor != null ? action('继续检索', () => search(result.method, result.nextCursor)) : null,
          ) : null,
          result?.audioState ? h(ListeningResults, { ...result, label: stamp, cue }) : null,
          result?.notes?.map((text, i) => h('div', { key: i, style: styles.fieldHint }, text)),
          result?.audioState === 'decode-failed' ? h('div', { style: styles.inlineError }, '无法解码，请检查 FFmpeg。') : null,
          status.archive ? h(RecordingMemory, { key: recordingId, recordingId, path, available: status.archive,
            query, stamp, cue, startMs, endMs }) : null,
        ) : null,
        error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null)
    }

    function TranscriptPane(props) {
      const {
        transcript, transcriptStatus, transcribeTask, speech, provider, preparing,
        activeTask, progress, query, setQuery, language, setLanguage,
        engine, setEngine, engines, selectedEngine, engineReady, asrStatus,
        engineBusy, loadAsrEngine, loadSpeech, checkAsrEngine, onConfigureEngine,
        startTranscribe, cancelTranscribe, activeSegmentId, seekTo, filteredSegments,
        editingId, setEditingId, draft, setDraft, saveSegment,
        recordingId, onSendToTts,
      } = props
      const status = transcript?.status || transcriptStatus?.status || 'none'
      const external = Boolean(selectedEngine) && !selectedEngine.builtin
      const providerPhase = preparing || provider?.preparation?.phase || 'unprepared'
      const canRetry = ['failed', 'cancelled', 'interrupted', 'none'].includes(status)
      const disabled = activeTask || !engineReady
      const total = transcript?.segments?.length || 0
      const matched = filteredSegments.length
      const cloud = Boolean(selectedEngine?.cloud)
      const engineMissing = external && !cloud && !engineReady
      const localService = engine === 'local-asr'
      const engineCold = (selectedEngine?.funasr || selectedEngine?.extension) && engineReady && !selectedEngine.loaded

      return h('div', null,
        h('div', { style: styles.toolbar },
          h('span', { style: { ...styles.badge, ...badgeStyleOf(status) } }, statusLabel(status)),
          transcript ? h('span', { style: styles.muted }, `r${transcript.textRevision || 1} · ${total} 段`) : null,
          !engineMissing ? h('button', { type: 'button', style: styles.linkButton, onClick: onConfigureEngine }, '识别模型') : null,
          h('span', { style: styles.spacer }),
          h('select', {
            style: { ...styles.select, flex: '1 1 162px', minWidth: 0, maxWidth: 260 }, value: engine || 'sensevoice',
            disabled: activeTask, 'aria-label': '转写引擎',
            title: selectedEngine?.description || '',
            onChange: (event) => {
              setEngine(event.target.value)
              if (transcript?.status === 'done') void loadSpeech()
            },
          }, engines.map((item) => h('option', { key: item.id, value: item.id }, item.builtin ? item.name : `${item.name}${item.available ? '' : item.cloud || item.managed ? '（未就绪）' : '（未配置）'}`))),
          h('select', {
            style: { ...styles.select, flex: 'none', width: 70 }, value: cloud || selectedEngine?.extension ? 'auto' : language,
            disabled: Boolean(activeTask || cloud || selectedEngine?.extension), 'aria-label': '转写语言',
            onChange: (event) => setLanguage(event.target.value),
          }, LANGUAGES.map(([value, label]) => h('option', { key: value, value }, label))),
          activeTask
            ? h('button', { type: 'button', style: styles.button, onClick: () => void cancelTranscribe() }, '取消')
            : h('button', {
                type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) }, disabled,
                onClick: () => void startTranscribe(),
              }, status === 'done' ? '重新转写' : '开始转写'),
        ),
        cloud ? h('div', { style: styles.noticeCard },
          engineReady ? '开始后会将录音发送给 DeepSeek 识别，可能产生费用。' : selectedEngine.reason || '云端识别暂不可用。',
          !engineReady ? h('button', { type: 'button', style: styles.linkButton, onClick: loadSpeech }, '重新检测') : null,
        ) : null,
        engineMissing
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardTitle }, `${selectedEngine?.name || engine} 未就绪`),
              h('div', { style: styles.muted }, selectedEngine?.reason || '到「模型管理 → 语音识别」配置此识别模型。'),
              h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                h('button', {
                  type: 'button', style: styles.primaryButton,
                  onClick: onConfigureEngine,
                }, '去配置'),
                h('button', {
                  type: 'button', style: styles.button, disabled: engineBusy === 'check',
                  onClick: () => void (localService || selectedEngine?.extension ? loadSpeech() : checkAsrEngine()),
                }, engineBusy === 'check' ? '检测中…' : '重新检测'),
                !localService && !selectedEngine?.extension && asrStatus?.configured === false && asrStatus?.hint
                  ? h('span', { style: styles.muted }, asrStatus.hint)
                  : null,
              ),
            )
          : null,
        engineCold
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardTitle }, selectedEngine?.name + ' 尚未加载'),
              h('div', { style: styles.muted }, selectedEngine?.managed
                ? '模型已配置，首次使用时加载。可在模型管理中预热或释放。'
                : asrStatus?.mode === 'command'
                ? `命令行模式每次转写都会冷启动加载模型（约 40–90 秒）。${asrStatus?.deviceName ? `当前设备：${asrStatus.deviceName}` : ''}`
                : `首次加载需要下载/读取约 1–2 GB 模型，之后常驻内存。${asrStatus?.deviceName ? `当前设备：${asrStatus.deviceName}` : ''}`),
              h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                !selectedEngine?.managed && asrStatus?.mode === 'command'
                  ? h('span', { style: styles.muted }, '直接点「开始转写」即可。')
                  : h('button', {
                      type: 'button', style: styles.primaryButton, disabled: engineBusy === engine,
                      onClick: () => void loadAsrEngine(),
                    }, engineBusy === engine ? '加载中…' : '加载模型'),
                !selectedEngine?.managed && asrStatus?.mode === 'command'
                  ? null
                  : h('span', { style: styles.muted }, '也可以直接点「开始转写」，进度会显示在下方。'),
              ),
            )
          : null,
        localService && engineReady ? h('div', { style: styles.fieldHint }, selectedEngine.description) : null,
        selectedEngine?.funasr && engineReady && asrStatus?.summary
          ? h('div', { style: { ...styles.muted, padding: '2px 2px 0' } }, asrStatus.summary)
          : null,
        !external && !provider
          ? h('div', { style: styles.card }, h('div', { style: styles.cardTitle }, '本地转写未启用'), h('div', { style: styles.muted }, '未找到插件专用 SenseVoice 服务，请检查 DSH 版本及插件加载情况。'))
          : !external && providerPhase === 'downloading'
            ? h('div', { style: styles.card },
                h('div', { style: styles.cardTitle }, '正在准备本地模型'),
                h('div', { style: styles.muted }, `${provider.preparation?.resource || 'model'} · ${formatBytes(provider.preparation?.completedBytes || 0)} / ${formatBytes(provider.preparation?.totalBytes || 0)}`),
                progressBar(Number(provider.preparation?.completedBytes || 0) / Math.max(1, Number(provider.preparation?.totalBytes || 1))),
              )
            : !external && providerPhase === 'failed'
              ? h('div', { style: styles.card }, h('div', { style: styles.cardTitle }, '本地模型准备失败'), h('div', { style: styles.inlineError }, provider.preparation?.message || '请重试'))
              : null,
        activeTask ? h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, `正在转写 · ${phaseLabel(transcribeTask.phase)}${transcribeTask.engine && transcribeTask.engine !== 'sensevoice' ? ` · ${engineLabelOf(engines, transcribeTask.engine)}` : ''}`),
          progressBar(progress),
          h('div', { style: styles.muted }, localService ? '正在逐段请求本机转写服务，耗时取决于服务响应速度。'
            : cloud ? '正在分段发送给 DeepSeek 识别。'
              : external ? '正在使用所选识别引擎转写。'
                : '首次使用可能需要下载约 239 MB 的 SenseVoice INT8 模型。'),
        ) : null,
        transcript && transcript.error && status !== 'done'
          ? h('div', { style: styles.card }, h('div', { style: styles.inlineError }, transcript.error))
          : null,
        status === 'done' && transcript
          ? h('div', null,
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
                transcript.engine
                  ? h('span', {
                      style: { ...styles.muted, flex: 'none', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      title: `当前转写引擎：${transcript.engine}`,
                    }, transcript.engine)
                  : null,
                h('input', {
                  style: { ...styles.input, flex: 1 },
                  placeholder: '搜索转写内容…', value: query,
                  onChange: (event) => setQuery(event.target.value),
                }),
                query.trim()
                  ? h('span', { style: { ...styles.muted, flex: 'none' } }, `${matched} / ${total}`)
                  : null,
                query
                  ? h('button', { type: 'button', style: styles.ghostButton, onClick: () => setQuery('') }, '清除')
                  : null,
              ),
              filteredSegments.length === 0
                ? h('div', { style: styles.muted }, '没有匹配的段落。')
                : filteredSegments.map((segment) => {
                    const isEditing = editingId === segment.id
                    const isActive = segment.id === activeSegmentId
                    return h('div', {
                      key: segment.id,
                      style: { ...styles.segment, cursor: 'pointer', ...(isActive ? styles.segmentActive : {}) },
                      onClick: (event) => {
                        if (event.target.closest('button, textarea, input')) return
                        seekTo(segment.startMs)
                      },
                    },
                      h('button', { type: 'button', style: styles.segTime, title: '从这一段播放', onClick: () => seekTo(segment.startMs) }, formatClock(segment.startMs / 1000)),
                      h('div', { style: styles.segText },
                        isEditing
                          ? h('div', null,
                              h('textarea', {
                                style: styles.textarea, rows: 2, value: draft, autoFocus: true,
                                onChange: (event) => setDraft(event.target.value),
                                onKeyDown: (event) => {
                                  if (event.key === 'Escape') { setEditingId(''); setDraft('') }
                                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void saveSegment(segment)
                                },
                              }),
                              h('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
                                h('button', { type: 'button', style: styles.primaryButton, onClick: () => void saveSegment(segment) }, '保存'),
                                h('button', { type: 'button', style: styles.ghostButton, onClick: () => { setEditingId(''); setDraft('') } }, '取消'),
                              ),
                            )
                          : h('div', null, displayText(segment)),
                        segment.editedText != null
                          ? h('div', { style: styles.segMeta }, `原文：${segment.text}`)
                          : null,
                      ),
                      h('div', { style: styles.segActions },
                        h('button', {
                          type: 'button', style: styles.tinyButton, title: '校对这一段',
                          onClick: () => { setEditingId(segment.id); setDraft(displayText(segment)) },
                        }, '校对'),
                        onSendToTts
                          ? h('button', {
                              type: 'button', style: styles.tinyButton, title: '把这一段送到语音合成',
                              onClick: () => onSendToTts(segment),
                            }, '配音')
                          : null,
                      ),
                    )
                  }),
              h('div', { style: styles.exportRow },
                h('span', { style: styles.muted }, '导出'),
                h('a', { style: styles.link, href: exportUrl(recordingId, 'txt'), download: '' }, 'TXT'),
                h('a', { style: styles.link, href: exportUrl(recordingId, 'md'), download: '' }, 'Markdown'),
                h('a', { style: styles.link, href: exportUrl(recordingId, 'srt'), download: '' }, 'SRT'),
              ),
            )
          : canRetry && !activeTask
            ? h('div', { style: { ...styles.muted, marginTop: 10, lineHeight: 1.9 } },
                status === 'none' ? '还没有转写。' : '转写没有完成。',
                h('br'),
                '点「开始转写」重试；可以先把语言设成具体语种，识别会更稳。',
              )
            : null,
      )
    }

    // ---------------------------------------------------------------------
    // Player

    function Player({ recording, seekRequest, onSeekHandled, speed, onSpeedChange, onProgress }) {
      const audioRef = useRef(null)
      const canvasRef = useRef(null)
      const [playing, setPlaying] = useState(false)
      const [time, setTime] = useState(0)
      const [playerError, setPlayerError] = useState('')
      const duration = Math.max(0.001, recording.durationMs / 1000)
      const audioUrl = `${API}/audio?id=${encodeURIComponent(recording.id)}`

      useEffect(() => {
        setPlaying(false)
        setTime(0)
        setPlayerError('')
        onProgress?.(0)
      }, [recording.id, onProgress])

      useEffect(() => {
        const audio = audioRef.current
        if (audio) audio.playbackRate = speed
      }, [speed, recording.id])

      useEffect(() => {
        drawWave(canvasRef.current, recording.peaks, Math.min(1, time / duration))
      }, [recording.peaks, time, duration])

      useEffect(() => {
        const onResize = () => drawWave(canvasRef.current, recording.peaks, Math.min(1, time / duration))
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [recording.peaks, time, duration])

      useEffect(() => {
        if (!seekRequest) return
        if (seekRequest.recordingId && seekRequest.recordingId !== recording.id) return
        const audio = audioRef.current
        if (!audio) return
        const next = Math.max(0, Math.min(duration, seekRequest.seconds))
        audio.currentTime = next
        setTime(next)
        playbackPositions.set(recording.id, next)
        onProgress?.(next * 1000)
        onSeekHandled?.(null)
        if (audio.paused) {
          void audio.play().then(() => setPlayerError('')).catch(error => {
            if (error.name !== 'AbortError') setPlayerError('已定位到这一段，请点击播放。')
          })
        }
      }, [duration, onProgress, onSeekHandled, recording.id, seekRequest])

      const toggle = useCallback(() => {
        const audio = audioRef.current
        if (!audio) return
        if (audio.paused) {
          audio.play().then(() => setPlayerError('')).catch((playError) => setPlayerError(playError?.message || '播放失败'))
        } else {
          audio.pause()
        }
      }, [])

      const seek = useCallback((event) => {
        const audio = audioRef.current
        if (!audio) return
        const rect = event.currentTarget.getBoundingClientRect()
        const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) : 0
        const next = ratio * duration
        audio.currentTime = next
        setTime(next)
        playbackPositions.set(recording.id, next)
        onProgress?.(next * 1000)
      }, [duration, onProgress, recording.id])

      return h('div', { style: styles.player },
        h('div', { style: styles.playerHead },
          h('div', { style: styles.playerTitle, title: recording.title }, recording.title),
          h('span', { style: styles.playerMeta }, formatDuration(recording.durationMs)),
        ),
        h('div', { style: styles.waveWrap },
          h('canvas', {
            ref: canvasRef,
            style: styles.wave,
            role: 'slider',
            'aria-label': '播放进度',
            'aria-valuemin': 0,
            'aria-valuemax': Math.round(duration),
            'aria-valuenow': Math.round(time),
            tabIndex: 0,
            onClick: seek,
            onKeyDown: (event) => {
              const audio = audioRef.current
              if (!audio) return
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault()
                const delta = event.key === 'ArrowRight' ? 5 : -5
                audio.currentTime = Math.min(duration, Math.max(0, audio.currentTime + delta))
                setTime(audio.currentTime)
                onProgress?.(audio.currentTime * 1000)
              } else if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault()
                toggle()
              }
            },
          }),
        ),
        h('div', { style: styles.controls },
          h('button', {
            type: 'button', style: styles.playButton, onClick: toggle,
            title: playing ? '暂停' : '播放', 'aria-label': playing ? '暂停' : '播放',
          }, playing ? '❚❚' : '▶'),
          h('span', { style: styles.time }, `${formatClock(time)} / ${formatClock(duration)}`),
          h('button', {
            type: 'button', style: styles.speedButton, title: '切换播放速度',
            onClick: () => onSpeedChange?.(nextSpeed(speed)),
          }, `${speed}×`),
          h('a', {
            href: audioUrl, download: `${recording.title || 'recording'}.wav`,
            style: styles.downloadLink,
          }, '下载 WAV'),
        ),
        playerError ? h('div', { style: { ...styles.inlineError, paddingTop: 6 } }, playerError) : null,
        h('audio', {
          ref: audioRef,
          src: audioUrl,
          preload: 'metadata',
          onPlay: () => setPlaying(true),
          onPause: () => setPlaying(false),
          onEnded: () => {
            setPlaying(false)
            setTime(0)
            playbackPositions.set(recording.id, 0)
            onProgress?.(0)
          },
          onLoadedMetadata: () => {
            const audio = audioRef.current
            if (!audio) return
            const saved = playbackPositions.get(recording.id) || 0
            if (saved > 1 && saved < Math.max(0, audio.duration - 1)) {
              audio.currentTime = saved
              setTime(saved)
              onProgress?.(saved * 1000)
            }
          },
          onTimeUpdate: () => {
            const current = audioRef.current?.currentTime || 0
            setTime(current)
            playbackPositions.set(recording.id, current)
            onProgress?.(current * 1000)
          },
          onError: () => setPlayerError('音频加载失败，请重新导入。'),
          style: { display: 'none' },
        }),
      )
    }

    // ---------------------------------------------------------------------
    // Helpers

    async function request(path, init) {
      if ((!init?.method || init.method === 'GET') && path.includes('sessionId=')) {
        const id = new URL(path, 'http://workbench.local').searchParams.get('sessionId')
        const ready = id && voiceRuntime?.whenOpen(id)
        if (ready && !(await ready)) throw new Error('会话已切换，请在当前会话重试。')
        init?.signal?.throwIfAborted()
      }
      const response = await fetch(`${API}${path}`, {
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
      if (!response.ok) throw new Error(describeError(body, response.status))
      return body
    }

    async function fileToCanonicalWav(file) {
      if (file.size > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
      const probedSeconds = await probeAudioDuration(file)
      if (probedSeconds && probedSeconds * 1000 > MAX_RECORDING_MS) throw new Error(TOO_LONG_MESSAGE)
      const source = await file.arrayBuffer()
      let decoded
      try {
        const probe = new OfflineAudioContext(1, 1, SAMPLE_RATE)
        decoded = await probe.decodeAudioData(source)
      } catch {
        throw new Error('无法解码这个音频文件；请换成 WAV、MP3 或 M4A。')
      }
      if (!decoded || !decoded.duration || !Number.isFinite(decoded.duration)) {
        throw new Error('音频时长为空，无法导入。')
      }
      if (decoded.duration * 1000 > MAX_RECORDING_MS) throw new Error(TOO_LONG_MESSAGE)
      const frames = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE))
      const offline = new OfflineAudioContext(1, frames, SAMPLE_RATE)
      const node = offline.createBufferSource()
      node.buffer = decoded
      node.connect(offline.destination)
      node.start(0)
      const rendered = await offline.startRendering()
      const samples = rendered.getChannelData(0)
      return {
        blob: encodeWav(samples),
        peaks: computePeaks(samples, 360),
        durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
      }
    }

    // Read container metadata before decodeAudioData allocates the full PCM
    // buffer. Some containers expose no reliable metadata, so decoding still
    // performs the authoritative duration check.
    function probeAudioDuration(file) {
      if (typeof Audio !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return Promise.resolve(null)
      }
      let objectUrl
      try {
        objectUrl = URL.createObjectURL(file)
      } catch {
        return Promise.resolve(null)
      }
      return new Promise((resolve) => {
        let audio
        try {
          audio = new Audio()
        } catch {
          URL.revokeObjectURL(objectUrl)
          resolve(null)
          return
        }
        let settled = false
        let timer
        const finish = (seconds) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          audio.removeEventListener('loadedmetadata', onMetadata)
          audio.removeEventListener('error', onError)
          try {
            audio.removeAttribute('src')
            audio.load()
          } catch {
            // The temporary element is discarded below.
          }
          URL.revokeObjectURL(objectUrl)
          resolve(seconds)
        }
        const onMetadata = () => {
          finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null)
        }
        const onError = () => finish(null)
        timer = setTimeout(() => finish(null), 2500)
        audio.addEventListener('loadedmetadata', onMetadata, { once: true })
        audio.addEventListener('error', onError, { once: true })
        audio.preload = 'metadata'
        audio.src = objectUrl
      })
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

    function computePeaks(samples, buckets) {
      const peaks = []
      const bucketSize = Math.max(1, Math.floor(samples.length / buckets))
      for (let bucket = 0; bucket < buckets; bucket += 1) {
        const start = bucket * bucketSize
        if (start >= samples.length) break
        const end = Math.min(samples.length, start + bucketSize)
        let peak = 0
        for (let i = start; i < end; i += 1) peak = Math.max(peak, Math.abs(samples[i]))
        peaks.push(Math.round(peak * 1000) / 1000)
      }
      return peaks
    }

    function writeAscii(view, offset, text) {
      for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
    }

    function uploadWav(fileName, wav, onProgress, source) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        const title = stripExtension(fileName) || '未命名录音'
        const query = new URLSearchParams({ title })
        if (source) {
          query.set('sessionId', source.sessionId)
          query.set('attachmentId', source.attachmentId)
          const abort = () => xhr.abort()
          source.signal.throwIfAborted()
          source.signal.addEventListener('abort', abort, { once: true })
          xhr.onloadend = () => source.signal.removeEventListener('abort', abort)
        }
        const url = API + '/recordings/import?' + query
        xhr.open('POST', url, true)
        xhr.setRequestHeader('content-type', 'audio/wav')
        xhr.setRequestHeader('x-audio-peaks', JSON.stringify(wav.peaks))
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
        }
        xhr.onload = () => {
          let body = null
          try { body = JSON.parse(xhr.responseText) } catch { /* non-JSON gateway error */ }
          if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body)
          else reject(new Error(describeError(body, xhr.status)))
        }
        xhr.onerror = () => reject(new Error('上传失败：无法连接本地服务。'))
        xhr.onabort = () => reject(new Error('上传已取消。'))
        xhr.send(wav.blob)
      })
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

    const workspaceKey = 'dsh-realvoice:workbench'
    const playbackPositions = new Map()
    let synthesisDraft = {}
    const workspaceState = new Map()
    function readWorkspaceState(surface) {
      try {
        // Keep the legacy location until each surface has its own history.
        const raw = window.sessionStorage.getItem(workspaceKey + ':' + surface) || window.sessionStorage.getItem(workspaceKey)
        if (raw) return JSON.parse(raw)
      } catch { /* Keep the in-memory state in a sandboxed webview. */ }
      return workspaceState.get(surface)
    }

    function writeWorkspaceState(surface, value) {
      workspaceState.set(surface, value)
      try { window.sessionStorage.setItem(workspaceKey + ':' + surface, JSON.stringify(value)) } catch {}
    }

    function ttsAudioUrl(id) {
      return `${API}/tts/audio?id=${encodeURIComponent(id)}`
    }

    function formatSpeed(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '1'
      return String(Math.round(number * 100) / 100)
    }

    function ttsStatusLabel(status) {
      if (status === 'running') return '合成中'
      if (status === 'done') return '已完成'
      if (status === 'failed') return '失败'
      if (status === 'cancelled') return '已取消'
      if (status === 'interrupted') return '已中断'
      return status || '未知'
    }

    function ttsBadgeStyle(status) {
      if (status === 'done') return styles.badgeDone
      if (status === 'failed') return styles.badgeError
      if (status === 'running') return styles.badgeRunning
      return {}
    }

    function versionStatusLabel(status) {
      if (status === 'ready') return '可用'
      if (status === 'training') return '训练中'
      if (status === 'failed') return '失败'
      if (status === 'disabled') return '已停用'
      return '无版本'
    }

    function sanitizeDownloadName(value) {
      return String(value || 'speech').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
    }

    function providerOf(speech) {
      if (!speech?.providers || speech.providers.length === 0) return null
      return speech.providers.find((provider) => provider.id === speech.providerId) || null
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

    function transcribeShort(recording) {
      const status = recording?.transcription?.status || 'none'
      if (status === 'done') return '已转写'
      if (status === 'running') return '转写中'
      if (status === 'failed') return '转写失败'
      if (status === 'cancelled') return '已取消'
      if (status === 'interrupted') return '已中断'
      return ''
    }

    function statusColorOf(recording) {
      const status = recording?.transcription?.status || 'none'
      if (status === 'done') return SUCCESS
      if (status === 'running') return BRAND
      if (status === 'failed') return DANGER
      return LINE
    }

    function badgeStyleOf(status) {
      if (status === 'done') return styles.badgeDone
      if (status === 'failed') return styles.badgeError
      if (status === 'running') return styles.badgeRunning
      return {}
    }

    function sourceLabelOf(source) {
      if (source === 'custom') return '自定义目录'
      if (source === 'default') return '默认位置'
      return '读取中'
    }

    function phaseLabel(phase) {
      if (!phase) return '准备中'
      if (String(phase).startsWith('transcribing')) return String(phase) === 'transcribing' ? '推理中' : String(phase).replace('transcribing ', '第 ') + ' 段'
      if (phase === 'downloading') return '下载模型'
      if (phase === 'loading') return '加载模型'
      if (phase === 'waking') return '唤醒模型'
      if (phase === 'preparing') return '准备模型'
      if (phase === 'segmenting') return '语音分段'
      if (phase === 'timing') return '对齐时间轴'
      if (phase === 'done') return '完成'
      return phase
    }

    function engineLabelOf(engines, id) {
      const found = (engines || []).find((item) => item.id === id)
      if (found) return found.name
      if (id === 'paraformer') return 'SeACo-Paraformer'
      if (id === 'nano') return 'Fun-ASR-Nano'
      return id || 'SenseVoice'
    }

    function displayText(segment) {
      return segment.editedText == null ? segment.text : segment.editedText
    }

    function exportUrl(recordingId, format) {
      return `${API}/export?id=${encodeURIComponent(recordingId)}&format=${format}`
    }

    function stripExtension(name) {
      return String(name || '').replace(/\.[^.]+$/, '').trim()
    }

    function hasFiles(event) {
      const types = event.dataTransfer?.types
      if (!types) return false
      return Array.from(types).includes('Files')
    }

    function nextSpeed(speed) {
      const index = SPEEDS.indexOf(Number(speed))
      return SPEEDS[(index + 1) % SPEEDS.length]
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

    function drawWave(canvas, peaks, progress) {
      if (!canvas) return
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!width || !height) return
      const dpr = window.devicePixelRatio || 1
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr)
        canvas.height = Math.round(height * dpr)
      }
      const context = canvas.getContext('2d')
      if (!context) return
      const computed = getComputedStyle(canvas)
      const activeColor = computed.getPropertyValue('--dsw-alias-label-secondary').trim() || '#646a73'
      const idleColor = computed.getPropertyValue('--dsw-alias-border-l3').trim() || 'rgba(0, 0, 0, 0.12)'
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)

      // 360 peaks across a ~370px panel would land between pixels and read as
      // blurry dots, so reduce to one bar per ~2.4px and keep the loudest peak
      // of each bucket.
      const source = Array.isArray(peaks) && peaks.length > 0 ? peaks : new Array(96).fill(0.05)
      const maxBars = Math.max(16, Math.floor(width / 2.4))
      let values = source.map((value) => Math.abs(Number(value) || 0))
      if (values.length > maxBars) {
        const groupSize = values.length / maxBars
        const reduced = []
        for (let bucket = 0; bucket < maxBars; bucket += 1) {
          const start = Math.floor(bucket * groupSize)
          const end = Math.max(start + 1, Math.floor((bucket + 1) * groupSize))
          let peak = 0
          for (let i = start; i < end && i < values.length; i += 1) peak = Math.max(peak, values[i])
          reduced.push(peak)
        }
        values = reduced
      }

      const slot = width / values.length
      const barWidth = Math.max(1.5, Math.min(3, slot * 0.7))
      const playedUntil = Math.max(0, Math.min(1, Number(progress) || 0)) * width
      for (let i = 0; i < values.length; i += 1) {
        const amplitude = Math.max(0.03, Math.min(1, values[i]))
        const barHeight = Math.max(2, amplitude * (height - 6))
        const x = i * slot + (slot - barWidth) / 2
        const y = (height - barHeight) / 2
        context.fillStyle = i * slot <= playedUntil ? activeColor : idleColor
        context.fillRect(x, y, barWidth, barHeight)
      }
    }

    // The conversation layer is deliberately transient. Audio, pending speech
    // and microphone tracks belong to the visible session, never to storage.
    let voiceRuntime
    const voicePath = (path, id) => '/voice/' + path + (id ? '?sessionId=' + encodeURIComponent(id) : '')
    const jsonPost = (body, signal) => ({
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    })
    const requestKey = () => crypto.randomUUID
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')

    function spokenText(value) {
      // Also suppress unfinished fences and URLs while tokens are arriving.
      return String(value || '')
        .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n')
        .replace(/`[^`\n]*(?:`|\n|$)/g, ' ')
        .replace(/!\[[^\]]*\](?:\([^)]*(?:\)|$))?/g, '')
        .replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, '$1')
        .replace(/(?:https?:\/\/|www\.)[^\s，。！？、）]+/gi, ' ')
        .replace(/<[^>\n]*(?:>|$)/g, ' ')
        .replace(/^\s*(?:#{1,6}|[-*+>]|[0-9]+\.)\s+/gm, '')
        .replace(/^[^\n]*\|[^\n]*\|[^\n]*$/gm, '')
        .replace(/[*_~#`]/g, '')
        .replace(/[\t ]+/g, ' ').replace(/\s*\n+\s*/g, '\n').trim()
    }

    function visibleReply(event) {
      const blocks = event?.data?.message?.content
      if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append' || event.data.interrupted || !Array.isArray(blocks)) return ''
      return blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
    }

    function speakableParts(value, final = true) {
      const parts = []
      let rest = value.trimStart()
      while (rest) {
        const end = rest.search(final ? /[。！？；\n!?]|[.](?=\s|$)/ : /[。！？；\n!?]|[.](?=\s)/)
        if (!final && end < 0 && rest.length < 180) break
        let length = end < 0 ? rest.length : end + 1
        if (length > 180) {
          const cut = Math.max(...['，', '、', ',', ' '].map(c => rest.lastIndexOf(c, 177)))
          length = cut >= 48 ? cut + 1 : 178
          if (/[\uD800-\uDBFF]/.test(rest[length - 1])) length++
        }
        const phrase = rest.slice(0, length).trim()
        if (/[\p{L}\p{N}]/u.test(phrase)) parts.push(phrase)
        rest = rest.slice(length).trimStart()
      }
      return parts
    }

    function briefReply(value) {
      const sentences = speakableParts(spokenText(value))
      if (!sentences.length) return ''
      const short = s => s.length <= 84 ? s : s.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '') + '…'
      const first = sentences[0]
      const last = sentences.at(-1)
      if (sentences.length === 1 || first === last) return short(first)
      return short(first) + ' ' + short(last)
    }

    // Turn state is fed only by new, contiguous session deltas. Hydration,
    // history pagination and replay must never start playback.
    function followReplies(source, options) {
      let revision = source.getSnapshot().revision
      let turn, epoch = 0, expected, ended
      const newTurn = (number, mode) => ({
        number, ...mode, step: 0, latest: '', voiced: false, sent: 0, raw: '', tasks: 0, failures: 0,
        spokenCalls: new Set(), scripted: false, retired: new Set(),
      })
      function resetStep(step) {
        if (turn.attempt) turn.retired.add(turn.attempt)
        Object.assign(turn, { step, attempt: null, raw: '', sent: 0, lastScan: 0, settled: false })
      }
      function interrupt(cut) {
        expected = null
        if (cut && turn) {
          turn.cut = turn.step
          turn.hold = true
          turn.latest = ''
          turn.spokenCalls.clear()
        }
        return { turn: turn?.number ?? null, epoch: ++epoch }
      }
      // Admission of a matching user message, not an arbitrary next chunk or
      // an Inbox receipt, is the boundary between old and redirected speech.
      function admitted() {
        const mode = options.mode()
        if (!mode) return
        const step = turn.step, retired = turn.retired
        if (turn.attempt) retired.add(turn.attempt)
        turn = { ...newTurn(turn.number, mode), step, retired }
        expected = null
      }
      function emit(value, final) {
        const parts = speakableParts(spokenText(value), final)
        for (let n = turn.sent; n < parts.length; n++) {
          turn.voiced = true
          options.say(parts[n])
          turn.sent++
        }
      }
      function consume(event, settlement) {
        const data = event?.data
        if (!data || document.hidden) return
        if (event.type === 'turn/start') {
          const mode = options.mode()
          turn = mode ? newTurn(data.turn, mode) : null
          if (turn) options.start()
          return
        }
        if (!turn) return
        if (event.type === 'user/message') {
          if (expected && data.source?.kind === 'user' && data.source.rpcId === expected) admitted()
          return
        }
        if (data.turn !== turn.number) return
        if (event.type === 'turn/end') ended = data.turn
        if (event.type === 'step/start' && data.step > turn.step) resetStep(data.step)
        if (data.step != null && data.step < turn.step) return
        if (turn.muted || turn.hold || turn.cut === turn.step) {
          if (event.type === 'turn/end') turn = null
          return
        }
        const attempt = settlement ?? data.attemptId
        if (event.type.startsWith('assistant/')) {
          if (data.step > turn.step) resetStep(data.step)
          if (turn.retired.has(attempt) || turn.settled) return
          if (attempt && turn.attempt && turn.attempt !== attempt) {
            if (event.type !== 'assistant/live-chunk') return
            resetStep(turn.step)
            options.stop()
          }
        }
        if (event.type === 'tool/call') {
          if (data.name === 'audio_workbench_say' && data.callId) turn.spokenCalls.add(String(data.callId))
          else turn.tasks++
        }
        if (event.type === 'tool/result' && event.surfaceOp === 'append') {
          const callId = String(data.message?.source?.callId)
          if (data.message?.isError) turn.failures++
          else if (turn.spokenCalls.delete(callId) && !turn.scripted && turn.reply !== 'off') {
            const script = spokenReplyOf(data.message)
            const phrases = speakableParts(spokenText(script))
            if (phrases.length) {
              if (turn.voiced) options.stop()
              turn.scripted = turn.voiced = true
              turn.latest = ''
              for (const phrase of phrases) options.say(phrase, 'script:' + callId)
            }
          }
        }
        if (turn.scripted && event.type.startsWith('assistant/')) return
        if (event.type === 'assistant/live-chunk' && turn.reply === 'full') {
          if (data.chunk?.type !== 'text-delta' || typeof data.chunk.text !== 'string') return
          if (turn.attempt !== data.attemptId) {
            turn.raw = ''
            turn.sent = turn.lastScan = 0
            turn.block = data.chunk.index
            turn.attempt = data.attemptId
          }
          if (turn.block !== data.chunk.index) {
            turn.raw += '\n'
            turn.block = data.chunk.index
          }
          turn.raw += data.chunk.text
          // Avoid rescanning a growing answer until there is a boundary.
          if (/[。！？；\n!?.]/.test(data.chunk.text) || turn.raw.length - (turn.lastScan || 0) >= 180) {
            turn.lastScan = turn.raw.length
            emit(turn.raw, false)
          }
        }
        if (event.type === 'assistant/attempt') {
          if (attempt) turn.retired.add(attempt)
          resetStep(turn.step)
          if (turn.reply === 'full') options.stop()
        }
        if (event.type === 'assistant/message') {
          if (attempt) turn.retired.add(attempt)
          turn.settled = true
          const text = visibleReply(event)
          if (text) {
            if (turn.reply === 'full') emit(text, true)
            if (turn.reply === 'brief') turn.latest = text
          }
          turn.sent = 0
          turn.raw = ''
          turn.lastScan = 0
        }
        if (event.type === 'turn/end') {
          const reason = data.reason?.kind || data.reason || data.status
          if (data.interrupted || ['aborted', 'cancelled', 'interrupted', 'forked'].includes(reason)) {
            options.stop()
          } else if (data.error || ['error', 'failed', 'blocked', 'max-tokens'].includes(reason)) {
            options.stop()
            if (turn.announce) {
              options.say(reason === 'blocked' ? '这次操作受阻，请查看会话里的提示。'
                : reason === 'max-tokens' ? '回复达到了长度限制，请查看会话。'
                  : '这次任务没能完成，请看一下会话里的提示。')
            }
          } else if (reason === 'completed' || !reason) {
            const summary = turn.reply === 'brief' ? briefReply(turn.latest) : ''
            if (summary) options.say(summary)
            if (turn.announce && (turn.tasks || turn.failures)) {
              if (turn.failures) options.say('操作中有报错，结果请看会话。')
              else if (!summary && !turn.voiced) options.say('这轮任务已结束，可以查看结果了。')
            }
          }
          turn = null
        }
      }
      const dispose = source.subscribe(() => {
        const snapshot = source.getSnapshot()
        if (revision === snapshot.revision) return
        const change = snapshot.change
        if (revision + 1 !== snapshot.revision || change.kind === 'replace') {
          if (turn && !turn.muted) options.stop()
          turn = null
          expected = null
          options.reset?.()
        }
        revision = snapshot.revision
        if (change.kind === 'append') for (const entry of change.entries) consume(entry.event)
        if (change.kind === 'settle-assistant') {
          if (change.entry) consume(change.entry.event, change.attemptId)
          // rc.3 also retires transient chunks without an entry AFTER a
          // successful assistant/message and step/end. Only an unsettled
          // attempt was abandoned. Its completed sibling may still be playing.
          else if (turn && !turn.settled && turn.attempt === change.attemptId) {
            options.stop()
            resetStep(turn.step)
          }
        }
      })
      return {
        dispose, interrupt,
        mute() { if (turn) turn.muted = true },
        current: () => turn?.number,
        ended: number => !turn && ended === number,
        // Join an already running session without narrating its history.
        join() {
          const rows = source.getSnapshot().entries
          const boundary = rows.findLast(row => ['turn/start', 'turn/end'].includes(row.event.type))?.event
          const mode = options.mode()
          if (mode && boundary?.type === 'turn/start') {
            const number = boundary.data.turn
            const step = rows.findLast(row => row.event.type === 'step/start' && row.event.data.turn === number)?.event.data.step || 0
            turn = { ...newTurn(number, mode), step, cut: step }
          }
        },
        expect(ticket, requestId, steer) {
          if (ticket !== epoch) return
          expected = requestId
          if (turn?.hold && !steer) turn.hold = false
        },
      }
    }

    async function readSpeechResponse(response, context, schedule, signal) {
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.message || describeError(body, response.status))
      }
      if (!/^audio\/pcm\b/.test(response.headers.get('content-type') || '')) {
        const buffer = await context.decodeAudioData(await response.arrayBuffer())
        signal.throwIfAborted()
        schedule(buffer, 1)
        return
      }
      const rate = Number(response.headers.get('x-sample-rate'))
      if (!response.body || !(rate >= 8000 && rate <= 96000)) throw new Error('语音流格式无法播放。')
      // Network chunks need not be aligned to a signed 16-bit PCM frame.
      const reader = response.body.getReader()
      let pending = new Uint8Array()
      let frames = 0
      try {
        for (;;) {
          const { value, done } = await reader.read()
          signal.throwIfAborted()
          if (value?.length) {
            const all = new Uint8Array(pending.length + value.length)
            all.set(pending)
            all.set(value, pending.length)
            pending = all
          }
          const count = Math.floor(pending.length / 2)
          if (count && (done || count >= rate * 0.08)) {
            const buffer = context.createBuffer(1, count, rate)
            const samples = buffer.getChannelData(0)
            const pcm = new DataView(pending.buffer, pending.byteOffset, count * 2)
            for (let i = 0; i < count; i++) samples[i] = pcm.getInt16(2 * i, true) / 32768
            schedule(buffer)
            frames += count
            pending = pending.slice(count * 2)
          }
          if (done) break
        }
        if (pending.length || !frames) throw new Error('收到的语音流不完整。')
      } finally {
        if (signal.aborted) await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    }

    function createSpeaker(sessionId, update) {
      let context, job, cancellation, analyser, meterTimer
      function connectOutput(source, audio) {
        if (!audio.createAnalyser) { source.connect(audio.destination); return }
        if (!analyser) {
          analyser = audio.createAnalyser()
          analyser.fftSize = 1024
          analyser.connect(audio.destination)
        }
        source.connect(analyser)
        if (!meterTimer) {
          const pcm = new Float32Array(analyser.fftSize)
          meterTimer = setInterval(() => {
            if (!job || job.paused) return
            analyser.getFloatTimeDomainData(pcm)
            let sum = 0
            for (const value of pcm) sum += value * value
            update({ outputLevel: Math.min(1, 7 * Math.sqrt(sum / pcm.length)) })
          }, 98)
        }
      }
      function idle() {
        if (meterTimer) { clearInterval(meterTimer); meterTimer = null }
        update({ speaking: false, paused: false, buffering: false, previewSource: '', messageId: null, outputLevel: 0 })
      }
      const cancel = (id, preview = false) => request(voicePath('cancel', preview ? null : sessionId), jsonPost({ requestId: id })).catch(() => {})
      function activate() {
        if (!context || context.state === 'closed') context = new AudioContext()
        if (context.state === 'suspended') void context.resume().catch(() => {})
        return context
      }
      function stop() {
        const prev = job
        job = null
        if (prev) {
          prev.abort.abort()
          if (prev.pending) cancellation = cancel(prev.pending, prev.preview)
          for (const source of prev.sources) {
            source.onended = null
            try { source.stop() } catch {}
            source.disconnect()
          }
        }
        if (context?.state === 'suspended') void context.resume().catch(() => {})
        idle()
      }
      function finish(run) {
        if (job !== run || run.busy || run.queue.length || run.sources.size) return
        job = null
        idle()
      }
      async function process(run) {
        if (run.busy || run.paused || job !== run) return
        run.busy = true
        try {
          const audio = activate()
          const signal = run.abort.signal
          while (run.queue.length && !run.paused) {
            if (run.until - audio.currentTime > 6) {
              await new Promise(resolve => setTimeout(resolve, 130))
              signal.throwIfAborted()
              continue
            }
            const { text, settings, preview } = run.queue.shift()
            if (cancellation) {
              await cancellation
              signal.throwIfAborted()
              cancellation = null
            }
            run.pending = requestKey()
            const { revision, provider, voiceId, modelId, speed } = settings
            const data = preview ? { revision, provider, voiceId, modelId, speed, text, preview: true }
              : settings.conversationEngine === 'follow' ? { revision, text, expectedProvider: provider, expectedVoice: voiceId } : { revision, text }
            run.preview = preview
            const owner = preview ? null : sessionId
            const url = API + voicePath('say', owner) + (owner ? '&' : '?') + 'requestId=' + run.pending
            const response = await fetch(url, { ...jsonPost(data, signal), credentials: 'same-origin', cache: 'no-store' })
            signal.throwIfAborted()
            // V5 already applied the speed during synthesis. The cloud stream is always at 1×.
            await readSpeechResponse(response, audio, (buffer, rate = provider === 'v5turbo' ? 1 : settings.speed) => {
              const source = audio.createBufferSource()
              source.buffer = buffer
              source.playbackRate.value = rate
              connectOutput(source, audio)
              run.sources.add(source)
              source.onended = () => {
                run.sources.delete(source)
                source.disconnect()
                finish(run)
              }
              const when = Math.max(audio.currentTime + 0.02, run.until)
              source.start(when)
              run.until = when + buffer.duration / rate
              if (audio.state === 'suspended') run.paused = true
              update({ buffering: false, paused: run.paused })
            }, signal)
            run.pending = null
          }
        } catch (error) {
          if (job !== run) return
          stop()
          update({ error: error.message || '语音播放失败。' })
        } finally {
          run.busy = false
          finish(run)
        }
      }
      function say(text, settings, previewSource = '', messageId = null) {
        if (!text?.trim() || !settings) return
        if (!job) {
          job = { abort: new AbortController(), until: 0, queue: [], sources: new Set(), paused: false }
          update({ speaking: true, buffering: true, previewSource, messageId, paused: false, error: '' })
        }
        job.queue.push({ text, settings, preview: Boolean(previewSource) })
        void process(job)
      }
      function pause() {
        const run = job
        if (!context || !run) return
        run.paused = !run.paused
        update({ paused: run.paused })
        if (run.paused) void context.suspend().catch(() => {})
        else void context.resume().then(() => process(run)).catch(() => {})
      }
      return {
        stop, activate, say, pause, cancel,
        dispose() {
          stop()
          analyser?.disconnect()
          analyser = null
          if (context && context.state !== 'closed') void context.close().catch(() => {})
          context = null
        },
      }
    }

    function voiceDetector({ playing, settings, level, onset, phrase, candidate }) {
      const factor = ({ low: 1.6, high: 0.7 })[settings.sensitivity] || 1
      const silence = SAMPLE_RATE * (settings.silenceMs ?? 500) / 1000
      let frames = [], samples = 0, hot = 0, noise = 0.003, speaking = false, quiet = 0
      return pcm => {
        const length = pcm.length
        if (!length) return
        let power = 0
        for (const value of pcm) power += value * value
        const rms = Math.sqrt(power / length)
        level(Math.min(1, rms * 12))
        const talking = playing()
        if (talking && !settings.interrupt && !speaking) {
          frames = []
          if (hot) candidate(false)
          samples = hot = 0
          return
        }
        const threshold = Math.max((talking ? 0.036 : 0.012) * factor, noise * (talking ? 4 : 3))
        if (!speaking && rms < threshold) noise = Math.min(0.025, noise * 0.96 + rms * 0.04)
        frames.push(pcm)
        samples += length
        if (!speaking) {
          while (samples > SAMPLE_RATE * 0.38 && frames.length > 1) samples -= frames.shift().length
          const prev = hot
          hot = rms >= threshold ? hot + length : 0
          if (!!prev !== !!hot) candidate(!!hot)
          if (hot < SAMPLE_RATE * (talking ? 0.14 : 0.088)) return
          speaking = true
          onset()
        }
        quiet = rms < Math.max(0.009 * factor, noise * 1.9) ? quiet + length : 0
        if (quiet < silence && samples < SAMPLE_RATE * 52) return
        const line = new Float32Array(samples)
        let cursor = 0
        for (const frame of frames) { line.set(frame, cursor); cursor += frame.length }
        phrase(line, Math.round(1000 * quiet / SAMPLE_RATE))
        samples = hot = quiet = 0
        frames = []
        speaking = false
      }
    }

    // Two independent serial consumers. A completed utterance is detached
    // before admission, so capture and ASR never wait on a prompt receipt.
    function speechPipeline({ signal, settings, start, recognize, submit, report, fail }) {
      const audio = [], batches = []
      let recording, timer, uncertain = false, recognizing = false, sending = false
      let samples = 0, count = 0, characters = 0
      const merge = settings.mergeSpeech !== false
      const overflow = () => fail(new Error('语音积压过多，已结束通话。未提交的片段已丢弃，请核对会话后重说。'))
      function status() {
        if (signal.aborted) return
        const label = recording ? '正在听' : batches.length && !sending && !recognizing ? '等待合并' : '聆听中'
        report([label, recognizing ? '识别中' : '', audio.length ? '待识别 ' + audio.length : '', sending ? '提交中' : ''].filter(Boolean).join(' · '))
      }
      async function flush() {
        if (sending || signal.aborted) return
        const batch = batches[0]
        if (!batch?.ready || batch.pending || (merge && (recording || uncertain))) return
        batches.shift()
        clearTimeout(timer)
        count -= batch.count
        const text = batch.text.trim()
        characters -= batch.text.length
        sending = true
        status()
        try {
          await submit(text, batch)
        } catch (err) { fail(err) } finally {
          sending = false
          status()
          void flush()
        }
      }
      async function pump() {
        if (recognizing || signal.aborted) return
        recognizing = true
        try {
          while (audio.length) {
            const { line, batch } = audio.shift()
            status()
            const recognized = await recognize(line)
            const text = recognized?.text?.trim()
            if (signal.aborted) return
            samples -= line.length
            if (text && /[\p{L}\p{N}]/u.test(text)) {
              const part = (/[a-z0-9]$/i.test(batch.text) && /^[a-z0-9]/i.test(text) ? ' ' : '') + text
              characters += part.length
              if (characters > 8000) return overflow()
              batch.text += part
              if (settings.liveSounds && Array.isArray(recognized.cues)) {
                batch.cues = [...new Set([...(batch.cues || []), ...recognized.cues])]
              }
              if (recognized.warning) batch.warning = recognized.warning
            } else batch.unclear = true
            batch.pending--
            void flush()
          }
        } catch (err) { fail(err) } finally { recognizing = false; status() }
      }
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        audio.length = batches.length = 0
        recording = null
      }, { once: true })
      return {
        candidate(active) {
          uncertain = active
          if (!active) void flush()
        },
        onset() {
          uncertain = false
          clearTimeout(timer)
          const position = start()
          recording = merge && batches.at(-1)
          if (!recording) {
            recording = { text: '', count: 0, pending: 0, turn: position.turn }
            batches.push(recording)
          }
          // Never retarget a delayed or cross-turn stop at the new Agent.
          if (recording.turn !== position.turn) recording.turn = null
          recording.epoch = position.epoch
          recording.ready = false
          status()
        },
        phrase(line, quietMs) {
          if (signal.aborted || !recording) return
          if (audio.length >= 8 || count >= 24 || samples + line.length > SAMPLE_RATE * 104) return overflow()
          const batch = recording
          recording = null
          batch.pending++
          batch.count++
          samples += line.length
          count++
          audio.push({ line, batch })
          // VAD already waited for the trailing silence. Both thresholds
          // refer to the same last voiced sample, independent of ASR latency.
          if (!merge) batch.ready = true
          else timer = setTimeout(() => {
            batch.ready = true
            void flush()
          }, Math.max(0, (settings.submitMs ?? 1200) - quietMs))
          void pump()
          status()
        },
      }
    }

    async function connectMic(signal, process, disconnected) {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('请在桌面端或安全连接中允许使用麦克风。')
      const mic = new AudioContext({ sampleRate: SAMPLE_RATE })
      let stream, node, input
      const release = () => {
        stream?.getTracks().forEach(track => track.stop())
        input?.disconnect()
        node?.disconnect()
        if (node?.port) node.port.close()
        if (node && 'onaudioprocess' in node) node.onaudioprocess = null
        if (mic.state !== 'closed') void mic.close().catch(() => {})
      }
      signal.addEventListener('abort', release, { once: true })
      try {
        await mic.resume()
        signal.throwIfAborted()
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        })
        signal.throwIfAborted()
        stream.getAudioTracks()[0]?.addEventListener('ended', disconnected, { once: true })
        input = mic.createMediaStreamSource(stream)
        if (mic.sampleRate !== SAMPLE_RATE) throw new Error('当前设备无法使用 16 kHz 语音采集。')
        if (mic.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
          const js = `class DshCapture extends AudioWorkletProcessor {
            constructor(){ super(); this.frame = new Float32Array(512); this.position = 0 }
            process(inputs) {
              const mono = inputs[0][0]
              if (mono) for (const value of mono) {
                this.frame[this.position++] = value
                if (this.position === this.frame.length) { this.port.postMessage(this.frame); this.position = 0 }
              }
              return true
            }
          }
          registerProcessor('workbench-voice-capture', DshCapture)`
          const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }))
          try {
            await mic.audioWorklet.addModule(url)
            signal.throwIfAborted()
            node = new AudioWorkletNode(mic, 'workbench-voice-capture')
            node.port.onmessage = e => { if (!signal.aborted) process(e.data) }
          } catch (error) {
            if (signal.aborted || !mic.createScriptProcessor) throw error
          } finally { URL.revokeObjectURL(url) }
        }
        if (!node) {
          node = mic.createScriptProcessor(1024, 1, 1)
          node.onaudioprocess = e => { if (!signal.aborted) process(e.inputBuffer.getChannelData(0).slice()) }
        }
        const mute = mic.createGain()
        mute.gain.value = 0
        input.connect(node)
        node.connect(mute)
        mute.connect(mic.destination)
      } catch (error) {
        release()
        if (error.name === 'NotAllowedError') throw new Error('麦克风权限未开启，请在系统或浏览器中允许。')
        if (error.name === 'NotFoundError') throw new Error('没有找到可用的麦克风。')
        throw error
      }
    }

    function needsLocalModel(profile) {
      return profile?.settings?.inputEngine === 'sensevoice' && profile.local?.available
        && !['standby', 'ready', 'waking'].includes(profile.local.phase)
    }

    function prepareLabel({ profile, preparing }) {
      if (preparing) return '准备中…'
      const phase = profile?.local?.phase
      if (phase === 'failed' || phase === 'cancelled') return '重试准备'
      return phase === 'downloading' ? '查看下载进度' : '准备本地模型'
    }

    function prepareNotice({ profile, preparing }) {
      const { phase, completedBytes, totalBytes } = profile.local
      if (phase === 'downloading' && totalBytes > 0) {
        const percent = Math.min(100, Math.floor((completedBytes || 0) / totalBytes * 100))
        return '正在下载本地识别模型 · ' + percent + '%（' + formatBytes(completedBytes) + ' / ' + formatBytes(totalBytes) + '）。麦克风保持关闭。'
      }
      if (preparing) return '正在准备本地识别模型。准备完成后，请手动开始对话。'
      return '首次使用可能需要下载 SenseVoice 模型。准备期间不会打开麦克风。'
    }

    function createConversation(ctx, id, claim, retire) {
      const subscribers = new Set()
      let state = { speaking: false, conversation: false, mic: '', level: 0, error: '', profile: null }
      const update = patch => {
        state = { ...state, ...patch }
        subscribers.forEach(listener => listener(state))
      }
      const speaker = createSpeaker(id, patch => {
        if (patch.error) {
          follower?.mute()
          if (capture) closeMic()
        }
        update(patch)
      })
      let capture, preparation, follower, pendingProfile
      let panels = 0, manual = 0, nativeOutput = true
      const binding = () => id ? ctx.get('sessions')?.binding(id) : undefined
      const error = err => update({ error: err?.message || '声音服务暂不可用。' })
      function stop() {
        manual++
        follower?.mute()
        speaker.stop()
      }
      function closeMic() {
        const old = capture
        capture = null
        old?.abort.abort()
        if (old?.key) {
          clearTimeout(old.timer)
          clearTimeout(old.expiry)
          void callRequest(old, 'close').catch(() => {})
        }
        if (old?.pending) speaker.cancel(old.pending)
        if (!panels) unwatchReplies()
        update({ mic: '', level: 0, feedback: '', mode: '' })
      }
      function leave() {
        stop()
        closeMic()
        preparation?.abort()
        preparation = null
        update({ error: '', conversation: false, preparing: false })
      }
      function changedOutput(before, after) {
        return before.conversationEngine === 'follow'
          && (after.conversationEngine !== 'follow' || before.provider !== after.provider || before.voiceId !== after.voiceId)
      }
      function profile(patch, owner = id) {
        // Opening settings during microphone startup shares the same selection.
        if (!patch && pendingProfile) return pendingProfile
        const pending = request(voicePath('profile', owner), patch && jsonPost(patch)).then(data => {
          if (pendingProfile !== pending) return state.profile
          const starting = capture && !capture.settings && !patch
          const before = state.profile?.settings
          if (!starting && before && (data.settings.revision !== before.revision || changedOutput(before, data.settings))) leave()
          update({ profile: data })
          return data
        }).finally(() => {
          if (pendingProfile === pending) pendingProfile = null
        })
        pendingProfile = pending
        return pending
      }
      async function confirmSpeech(data, types, signal, owner = id) {
        const next = await confirmCloudUse(owner, types, data, signal)
        if (!next || signal?.aborted || document.hidden || state.profile !== data) return null
        // A consent-only revision belongs to the action starting now. Do not
        // tear down the microphone or player as for an unrelated profile edit.
        if (next !== data) {
          update({ profile: next })
          if (changedOutput(data.settings, next.settings)) throw new Error('朗读设置已更改，请重试。')
        }
        return next.settings
      }
      async function read(messageId, script) {
        if (state.speaking && state.messageId === messageId) { stop(); return }
        stop()
        const ticket = manual
        try {
          claim(id)
          speaker.activate()
          const rows = script ? [] : binding()?.eventSource.getSnapshot().entries || []
          const row = rows.findLast(item => item.event?.type === 'assistant/message' && item.event.data.message?.id === messageId)
          const parts = speakableParts(spokenText(script || visibleReply(row?.event)))
          if (!parts.length) throw new Error('这条回复中没有适合朗读的正文。')
          const selected = state.profile ?? await profile()
          if (!selected || ticket !== manual || document.hidden) return
          if (!selected.settings.provider) throw new Error(followUnavailable)
          const settings = selected.settings.provider === 'deepseek' ? await confirmSpeech(selected, ['tts']) : selected.settings
          if (!settings || ticket !== manual || document.hidden) return
          for (const phrase of parts) speaker.say(phrase, settings, '', messageId)
        } catch (err) { if (ticket === manual) error(err) }
      }
      function valid(run) {
        const snapshot = run.session?.getSnapshot?.()
        return capture === run && !document.hidden && !run.abort.signal.aborted
          && binding()?.session === run.session && !snapshot?.removed
          && (!snapshot?.openState || snapshot.openState === 'open')
          && (!run.connection || (run.generation && run.generation === run.connection.getSnapshot()))
      }
      function check(run) {
        if (!valid(run)) throw new Error('连接或会话已变化，未提交的语音已丢弃。')
      }
      function failCall(run, err) {
        if (run !== capture) return
        stop()
        closeMic()
        error(err)
      }
      function callRequest(run, action, extra = {}) {
        const body = { action, requestId: run.key, revision: run.settings.revision, ...extra }
        const init = action === 'close' ? { ...jsonPost(body), keepalive: true } : jsonPost(body, run.abort.signal)
        return request(voicePath('call', id), init)
      }
      function heartbeat(run) {
        run.timer = setTimeout(async () => {
          try {
            check(run)
            await callRequest(run, 'ping')
            check(run)
            heartbeat(run)
          } catch (err) { failCall(run, err) }
        }, 3000)
        clearTimeout(run.expiry)
        run.expiry = setTimeout(() => failCall(run, new Error('通话连接超时，已关闭麦克风。')), 9000)
      }
      async function recognize(run, line) {
        check(run)
        const key = run.pending = requestKey()
        try {
          const data = await request(voicePath('listen', id) + '&revision=' + run.settings.revision + '&requestId=' + key, {
            method: 'POST', body: encodeWav(line), headers: { 'content-type': 'audio/wav' }, signal: run.abort.signal,
          })
          check(run)
          return data
        } finally { run.pending = null }
      }
      function inboxOf(session) {
        return session.projections?.faceOf('inbox').getSnapshot()
      }
      function cleanInbox(session) {
        const snapshot = session.getSnapshot()
        const inbox = inboxOf(session)
        return snapshot.running === false && !snapshot.subagent && !snapshot.awaitingFirstTurn
          && snapshot.pendingSubmissions?.length === 0 && inbox?.['next-turn']?.length === 0 && inbox['next-step']?.length === 0
      }
      async function submitSpeech(run, text, batch) {
        check(run)
        if (!text || batch.unclear) {
          follower.expect(batch.epoch)
          update({ feedback: '有片段未听清，本次未发送，请重说。' })
          return
        }
        const { session, abort: { signal } } = run
        const before = session.getSnapshot()
        const target = before.running && !before.subagent && follower.current() === batch.turn ? batch.turn : null
        const result = await callRequest(run, 'route', { text, turn: target })
        check(run)
        const notices = {
          disabled: '语音停止未开启，未取消或发送。',
          stale: '原轮次已改变或无法核对，未取消或发送。',
          background: '后台任务请在对应任务页取消。',
          silence: '已停止朗读，任务继续。',
        }
        if (result.kind === 'hangup') { leave(); return }
        if (notices[result.kind]) {
          if (result.kind === 'silence') stop()
          follower.expect(batch.epoch)
          update({ feedback: notices[result.kind] })
          return
        }
        const protectedMessage = '请先核对会话与待处理消息。已结束通话，未自动发送新要求。'
        if (result.kind === 'protected') throw new Error(protectedMessage)
        const redirect = result.kind === 'stopped'
        if (redirect) {
          // The Host saw the exact aborted turn and reached quiescence. The
          // client event window and Inbox can trail that acknowledgment.
          for (let n = 0; n < 30 && (follower.current() === target || session.getSnapshot().running); n++) {
            await new Promise(resolve => setTimeout(resolve, 40))
            check(run)
          }
          if (target == null || !follower.ended(target) || before.pendingSubmissions?.length
            || !cleanInbox(session)) throw new Error(protectedMessage)
          text = result.redirect
          if (!text) {
            follower.expect(batch.epoch)
            update({ feedback: '已停止当前轮次。' })
            return
          }
        } else if (result.kind !== 'send') throw new Error('无法确认发送方式，请重试。')
        const busy = session.getSnapshot().running
        // A fresh followup wakes retained work after a prior cancellation.
        // Require native review even if the user has reopened the microphone.
        const inbox = inboxOf(session)
        if (!busy && (inbox?.['next-turn']?.length || inbox?.['next-step']?.some(item => item.source?.kind === 'user'))) {
          throw new Error(protectedMessage)
        }
        const mode = !busy || redirect ? 'queue' : state.mode === 'smart' ? result.mode : state.mode
        // Classify commands on the user's transcript alone, before adding any cues.
        if (!redirect && batch.cues?.length) text += '\n【本机声音线索，仅供参考】' + batch.cues.join('、')
        const early = Promise.withResolvers()
        // Do not read the composer, consume its attachments or run slash commands.
        const handle = session.beginSubmission({
          text, mode, attachments: [], onAccept: () => early.resolve({ ok: true }),
          onRetire: outcome => { if (outcome.reason === 'failed') early.resolve(null) },
        })
        const expire = () => early.resolve(null)
        const timeout = setTimeout(expire, 30000)
        signal.addEventListener('abort', expire, { once: true })
        try {
          check(run)
          follower.expect(batch.epoch, handle.requestId, mode === 'steer')
          const receipt = await Promise.race([
            session.prompt([{ type: 'text', text }], mode, signal, handle.requestId),
            early.promise,
          ])
          check(run)
          if (!receipt?.ok) throw new Error('无法确认语音已送达，请核对会话后再试。')
          update({ feedback: (redirect ? '已停止原轮次并发送新要求' : !busy ? '已发送'
            : mode === 'steer' ? '已提交引导' : '已排队，可在待处理消息中编辑') + (batch.warning ? ' · ' + batch.warning : '') })
        } catch (err) {
          handle.abandon()
          throw err
        } finally {
          clearTimeout(timeout)
          signal.removeEventListener('abort', expire)
        }
      }
      // The host starts model preparation asynchronously. Keep this gesture
      // separate from opening a microphone, even when preparation is fast.
      async function prepareLocal() {
        if (!state.conversation || preparation || !needsLocalModel(state.profile)) return
        const run = preparation = new AbortController()
        const { signal } = run
        const start = () => request('/speech/prepare?sessionId=' + encodeURIComponent(id), jsonPost({}, signal))
        update({ preparing: true, error: '' })
        try {
          await start()
          const until = Date.now() + 45 * 60_000
          let retried = false
          while (!signal.aborted) {
            const local = await request(voicePath('local', id), { signal })
            signal.throwIfAborted()
            update({ profile: { ...state.profile, local } })
            if (!local?.available) throw new Error('未找到本地识别服务。')
            if (['ready', 'standby'].includes(local.phase)) return
            if (local.phase === 'failed') throw new Error('模型准备失败，请检查网络和可用空间后重试。')
            if (local.phase === 'cancelled') throw new Error('模型准备已取消。')
            if (Date.now() >= until) throw new Error('等待本地模型超时，请刷新后再试。')
            // DSH may still be inspecting its cache on the first call.
            if (local.phase === 'unprepared' && !retried) { retried = true; await start() }
            await new Promise(resolve => setTimeout(resolve, 850))
          }
        } catch (err) {
          if (!signal.aborted) error(err)
        } finally {
          if (preparation === run) { preparation = null; update({ preparing: false }) }
        }
      }
      async function listen() {
        if (capture) { leave(); return }
        if (preparation) return
        leave()
        claim(id)
        const run = { abort: new AbortController(), session: binding()?.session }
        capture = run
        update({ conversation: true, mic: '准备中' })
        try {
          if (!run.session || !binding()?.eventSource) throw new Error('请先进入当前会话的对话页。')
          speaker.activate()
          const data = await profile()
          if (capture !== run) return
          if (!data) { leave(); return }
          const settings = data.settings
          if (settings.inputEngine === 'deepseek') {
            if (!data.cloud.asr.available) throw new Error(data.cloud.asr.reason || '云端识别暂不可用。')
          } else if (!data.local.available) throw new Error('请先在「语音交互」准备本地识别服务。')
          const signal = run.abort.signal
          if (!settings.provider) throw new Error(followUnavailable)
          const catalog = await request(`/tts?sessionId=${encodeURIComponent(id)}&provider=${settings.provider}`, { signal })
          signal.throwIfAborted()
          if (!catalog.engine?.available) throw new Error(catalog.engine?.message || '请在「语音交互」选择可用的朗读引擎。')
          if (!catalog.voices?.length || (settings.voiceId && !catalog.voices.some(v => v.id === settings.voiceId))) {
            throw new Error('没有选中可用的声音，请前往「语音交互」重新选择。')
          }
          if (settings.modelId && !catalog.engine.models?.includes(settings.modelId)) {
            throw new Error('朗读模型已失效，请前往「语音交互」重新选择。')
          }
          if (needsLocalModel(data)) {
            closeMic()
            return
          }
          const transfers = []
          if (settings.inputEngine === 'deepseek') transfers.push('asr')
          if (settings.provider === 'deepseek') transfers.push('tts')
          run.settings = transfers.length ? await confirmSpeech(data, transfers, signal) : settings
          if (capture !== run) return
          if (!run.settings || binding()?.session !== run.session || document.hidden) { leave(); return }
          check(run)
          run.connection = ctx.get?.('connection')?.generation
          run.generation = run.connection?.getSnapshot()
          const changed = () => {
            if (!valid(run)) failCall(run, new Error('连接或会话已变化，已结束通话。'))
          }
          const releaseSession = run.session.subscribe?.(changed)
          const releaseConnection = run.connection?.subscribe(changed)
          signal.addEventListener('abort', () => {
            releaseSession?.()
            releaseConnection?.()
          }, { once: true })
          check(run)
          if (!run.session.beginSubmission || !run.session.getSnapshot) throw new Error('当前 DSH 不支持语音提交。')
          let last = 0
          const pipeline = speechPipeline({
            signal, settings: run.settings,
            start() {
              const position = follower.interrupt(run.settings.interrupt)
              if (run.settings.interrupt) { manual++; speaker.stop() }
              update({ feedback: '' })
              return position
            },
            recognize: line => recognize(run, line),
            submit: (text, batch) => submitSpeech(run, text, batch),
            report: mic => update({ mic }),
            fail: err => failCall(run, err),
          })
          const detect = voiceDetector({
            ...pipeline, settings: run.settings,
            playing: () => state.speaking && !state.paused,
            level: value => {
              if (Date.now() - last > 95) { last = Date.now(); update({ level: value }) }
            },
          })
          await connectMic(signal, frame => {
            if (!run.ready || capture !== run) return
            if (!valid(run)) changed()
            else detect(frame)
          }, () => failCall(run, new Error('麦克风已断开。')))
          check(run)
          run.key = requestKey()
          run.expiry = setTimeout(() => failCall(run, new Error('建立通话超时。')), 9000)
          await callRequest(run, 'open')
          check(run)
          heartbeat(run)
          run.ready = true
          watchReplies()
          if (run.session.getSnapshot().running) follower.join()
          update({ mic: '聆听中', mode: run.settings.voiceMode || 'smart' })
          if (settings.inputEngine === 'sensevoice' && data.local.phase === 'standby') {
            // Overlap local worker startup with the first utterance. No audio
            // is sent here. /listen still checks readiness and reports errors.
            void request('/speech/prepare?sessionId=' + encodeURIComponent(id), jsonPost({ warmOnly: true }, signal)).catch(() => {})
          }
        } catch (err) {
          if (capture === run) { closeMic(); error(err) }
        }
      }
      function watchReplies() {
        const source = binding()?.eventSource
        if (!source || follower) return
        follower = followReplies(source, {
          mode() {
            const settings = state.profile?.settings
            if (!settings?.provider || (capture && !capture.settings)) return null
            if (!capture && (nativeOutput || (settings.reply === 'off' && !settings.announce))) return null
            if (settings.provider === 'deepseek' && !settings.allowDeepSeekTts) return null
            return { reply: capture && settings.reply === 'off' ? 'full' : settings.reply, announce: settings.announce }
          },
          start() { manual++; speaker.stop() },
          reset() { if (capture?.ready) failCall(capture, new Error('会话已重新加载，已结束通话。')) },
          stop: speaker.stop,
          say: (phrase, messageId) => speaker.say(phrase, state.profile.settings, '', messageId),
        })
      }
      function unwatchReplies() {
        follower?.dispose()
        follower = null
      }
      // Only an open settings page or a live conversation needs reply events.
      // Closing settings must leave the composer's microphone and playback intact.
      function attachPanel() {
        if (!panels) nativeOutput = true
        panels++
        watchReplies()
        return () => {
          panels--
          if (panels || capture) return
          unwatchReplies()
          manual++
          speaker.dispose()
        }
      }
      function detach() {
        unwatchReplies()
        leave()
        speaker.dispose()
      }
      return {
        get: () => state,
        subscribe(fn) {
          subscribers.add(fn)
          fn(state)
          return () => {
            subscribers.delete(fn)
            Promise.resolve().then(() => { if (!panels && !subscribers.size) retire(id) })
          }
        },
        attachPanel, detach, leave, read, profile, stop, listen, prepareLocal,
        chooseMode(mode) { if (capture?.ready) update({ mode }) },
        useNativeOutput(enabled) {
          if (enabled && !nativeOutput && !capture) stop()
          nativeOutput = Boolean(enabled)
        },
        pause: speaker.pause,
        unlock() { try { speaker.activate() } catch (err) { error(err) } },
        async preview(text, settings, source = 'conversation') {
          claim(id)
          stop()
          const ticket = manual
          try {
            if (settings.provider === 'deepseek') {
              speaker.activate()
              const selected = state.profile ?? await profile(null, null)
              if (!selected || selected.settings.revision !== settings.revision || ticket !== manual) return
              const confirmed = await confirmSpeech(selected, ['tts'], undefined, null)
              if (!confirmed || ticket !== manual) return
              settings = { ...settings, revision: confirmed.revision }
            }
            speaker.say(text, settings, source)
          } catch (err) { if (ticket === manual) error(err) }
        },
      }
    }

    function createVoiceRuntime(ctx) {
      const sessions = new Map()
      // DSH mounts a history tab before its session is present in the Host's
      // live store. Share one wait across the sidebar and the composer, without
      // opening another session or replaying any chat events.
      const opening = new Map()
      function whenOpen(id) {
        const session = ctx.get('sessions')?.binding(id)?.session
        const pending = () => ['cold', 'loading'].includes(session?.getSnapshot?.()?.openState)
        if (!session?.subscribe || !pending()) return
        const previous = opening.get(id)
        if (previous?.session === session) return previous.ready
        previous?.finish(false)
        let release, timer, resolve
        const ready = new Promise(done => { resolve = done })
        function finish(valid) {
          if (opening.get(id)?.ready !== ready) return
          opening.delete(id)
          clearTimeout(timer)
          release?.()
          resolve(valid)
        }
        const check = () => {
          if (ctx.get('sessions')?.binding(id)?.session !== session) finish(false)
          else if (!pending()) finish(true)
        }
        opening.set(id, { session, ready, finish })
        // The Host still validates the exact requested session on every read.
        timer = setTimeout(() => finish(ctx.get('sessions')?.binding(id)?.session === session), 5000)
        release = session.subscribe(check)
        check()
        return ready
      }

      function claim(id) {
        for (const [owner, voice] of sessions) {
          if (owner !== id && (voice.get().conversation || voice.get().speaking)) voice.leave()
        }
      }
      const suspend = () => {
        for (const voice of sessions.values()) voice.leave()
      }
      function retire(id) {
        opening.get(id)?.finish(false)
        sessions.get(id)?.detach()
        sessions.delete(id)
      }
      const visibility = () => { if (document.hidden) suspend() }
      window.document?.addEventListener('visibilitychange', visibility)
      window.addEventListener?.('pagehide', suspend)
      return {
        whenOpen, suspend,
        for(id = null) {
          if (!sessions.has(id)) sessions.set(id, createConversation(ctx, id, claim, retire))
          return sessions.get(id)
        },
        dispose() {
          window.document?.removeEventListener('visibilitychange', visibility)
          window.removeEventListener?.('pagehide', suspend)
          for (const wait of opening.values()) wait.finish(false)
          for (const voice of sessions.values()) voice.detach()
          sessions.clear()
        },
      }
    }

    function useConversation(id) {
      const voice = voiceRuntime.for(id)
      const [state, set] = useState(voice.get)
      useEffect(() => voice.subscribe(set), [voice])
      return [voice, state]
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

    function VoiceMeter({ level, active }) {
      return h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'center', gap: 2, height: 22 } },
        [0.36, 0.8, 0.48, 1, 0.65, 0.42, 0.7, 0.32].map((item, key) => h('span', {
          key, style: {
            width: 2.5, borderRadius: 4, height: 3 + item * (active ? 7 + 12 * (level || 0) : 4),
            background: active ? LINK : FAINT, transition: 'height .09s linear',
          },
        })),
      )
    }

    function VoiceControls({ voice, state }) {
      return h(React.Fragment, null,
        state.speaking ? h('button', { type: 'button', style: styles.button, onClick: voice.pause }, state.paused ? '继续播放' : '暂停') : null,
        state.speaking ? h('button', { type: 'button', style: styles.button, onClick: voice.stop }, '停止朗读') : null,
      )
    }

    const voiceStatus = state => [
      state.mic, state.speaking ? (state.paused ? '已暂停' : state.buffering ? '正在合成' : '正在朗读') : '',
    ].filter(Boolean).join(' · ')

    function voiceDisclaimer(settings) {
      const cloud = settings?.inputEngine === 'deepseek' ? '录音会发给 DeepSeek 识别。' : ''
      return cloud +
        (settings?.provider === 'deepseek' ? '回复会发给 DeepSeek 合成。' : '') +
        (settings?.inputEngine === 'deepseek' || settings?.provider === 'deepseek' ? '云端语音可能计费。' : '')
    }

    function ConversationButton({ sessionId }) {
      const [voice, state] = useConversation(sessionId)
      const button = useRef(null)
      const [hovered, setHovered] = useState(false)
      const listening = Boolean(state.mic)
      useEffect(() => {
        if (!state.conversation) return
        const exit = () => { if (voice.get().conversation) voice.leave() }
        const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented) exit() }
        document.addEventListener('keydown', escape)
        // DSH hides standard controls during native dictation. Observe only
        // our own button so a hidden composer cannot continue capturing.
        const observer = button.current && new ResizeObserver(entries => {
          if (entries.some(entry => !entry.contentRect.width)) exit()
        })
        observer?.observe(button.current)
        return () => {
          observer?.disconnect()
          document.removeEventListener('keydown', escape)
          exit()
        }
      }, [voice, state.conversation])
      return h('button', {
        ref: button, type: 'button', 'aria-pressed': listening, disabled: state.preparing,
        'aria-label': listening ? '结束语音对话' : '语音对话',
        title: listening ? '结束语音对话（Esc）' : state.preparing ? '正在准备本地识别模型' : '语音对话 · 停顿后自动发送',
        style: {
          // Place the waveform after the model picker, beside dictation.
          order: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 28, height: 28, flexShrink: 0, padding: 0, border: 0, borderRadius: '50%',
          color: listening ? ON_BRAND : INK, background: listening ? BRAND : hovered ? SOFT : 'transparent',
          cursor: state.preparing ? 'wait' : 'pointer',
        },
        onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false),
        onClick: voice.listen,
      }, voiceIcon(listening ? 'stop' : 'wave', 18))
    }

    function ConversationDock({ sessionId }) {
      const [voice, state] = useConversation(sessionId)
      if (!state.conversation) return null
      const cold = !state.mic && needsLocalModel(state.profile)
      const notice = state.error || (cold ? prepareNotice(state) : '本地识别模型已就绪，点击声波按钮开始对话。')
      return h('div', {
        style: {
          display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 12px',
          width: '100%', maxWidth: 800, boxSizing: 'border-box', margin: '0 auto 6px',
          fontSize: 13, lineHeight: 1.5, color: INK, background: SOFT, borderRadius: 12,
        },
      }, state.mic ? h(React.Fragment, null,
        h(VoiceMeter, { active: true, level: Math.max(state.level, state.outputLevel || 0) }),
        h('span', { role: 'status' }, voiceStatus(state)),
        state.mode ? h('select', { 'aria-label': '本次通话插话方式', value: state.mode,
          style: { ...styles.select, width: 'auto', height: 28, fontSize: 12 },
          onChange: event => voice.chooseMode(event.target.value),
        }, callModes.map(([value, name]) => h('option', { key: value, value }, name))) : null,
        h('span', { style: { color: MUTED, flex: '1 1 auto' } }, state.feedback || '停顿后自动发送'),
        state.profile?.settings.voiceStop ? h('span', { style: { color: MUTED } }, '可语音停止本轮') : null,
        h(VoiceControls, { voice, state }),
      ) : h(React.Fragment, null,
        h('span', {
          role: state.error ? 'alert' : 'status',
          style: { color: state.error ? DANGER : INK, flex: '1 1 180px', overflowWrap: 'anywhere' },
        }, notice),
        cold ? h('button', { type: 'button', style: styles.linkButton, disabled: state.preparing, onClick: voice.prepareLocal }, prepareLabel(state)) : null,
        h('button', { type: 'button', style: styles.ghostButton, onClick: voice.leave }, '关闭'),
      ))
    }

    function WorkbenchPage() {
      return h('div', { style: { height: '100%', minHeight: 0, overflow: 'hidden', background: LAYER } },
        h('div', { style: { maxWidth: 1280, height: '100%', margin: '0 auto' } }, h(Panel, { surface: 'main' })))
    }

    function SessionPanel({ sessionId }) {
      return h(Panel, { surface: 'sidebar', sessionId })
    }

    function workbenchArtifactUrl(value, allowedPaths) {
      if (typeof value !== 'string' || !value.startsWith(`${API}/`)) return ''
      const parsed = new URL(value, 'http://workbench.local')
      if (parsed.origin !== 'http://workbench.local' || !allowedPaths.includes(parsed.pathname)) return ''
      return `${parsed.pathname.slice(1)}${parsed.search}`
    }

    const ARTIFACT_TOOLS = {
      audio_workbench_models: '本机模型与任务恢复',
      audio_workbench_view: '查看音视频',
      audio_workbench_transcribe: '录音转写',
      audio_workbench_task: '语音任务',
      audio_workbench_say: '口头答复',
      audio_workbench_tts: '语音合成',
      audio_workbench_export: '转写导出',
    }

    function readToolResult(result) {
      const output = result?.content?.find((item) => item.type === 'text')?.text || ''
      const line = output.indexOf('\n')
      let details
      try {
        if (line !== -1 && !result?.isError) details = JSON.parse(output.slice(line + 1))
      } catch {
        // Older or non-Workbench tool results can still display their text.
      }
      return { summary: line > 0 ? output.slice(0, line) : output, details }
    }

    function spokenReplyOf(result) {
      const text = readToolResult(result).details?.spokenReply
      return typeof text === 'string' && text.length <= 500 ? text.trim() : ''
    }

    function SpokenReply({ sessionId, artifact }) {
      const voice = voiceRuntime.for(sessionId)
      const [playing, set] = useState(false)
      const key = 'script:' + artifact.callId
      useEffect(() => voice.subscribe(state => set(Boolean(state.speaking && state.messageId === key))), [voice, key])
      return h('div', { style: { ...styles.buttonRow, gap: 9, color: INK } },
        h('button', {
          type: 'button', style: { ...styles.button, display: 'inline-flex', gap: 6, alignItems: 'center', color: LINK, padding: '6px 11px' },
          onClick: () => void voice.read(key, artifact.spokenReply),
        }, voiceIcon(playing ? 'stop' : 'wave', 16), playing ? '停止口头答复' : '播放口头答复'),
        h('details', { style: { fontSize: 12, color: MUTED, minWidth: 0 } },
          h('summary', { style: { cursor: 'pointer' } }, '查看口播稿'),
          h('div', { style: { maxWidth: 480, marginTop: 5, overflowWrap: 'anywhere' } }, artifact.spokenReply),
        ),
      )
    }

    function WorkbenchArtifact({ artifact }) {
      const audio = workbenchArtifactUrl(artifact?.audioUrl, [`${API}/tts/audio`])
      const download = workbenchArtifactUrl(artifact?.downloadUrl, [`${API}/tts/audio`, `${API}/export`])
      if (!download) return null
      return h('div', { style: { marginTop: 5, maxWidth: 420 } },
        audio ? h('audio', { controls: true, src: audio, preload: 'none', style: { width: '100%', marginTop: 6 } }) : null,
        h('a', { href: download, download: artifact.name || '', style: styles.link },
          artifact.name ? `下载 ${artifact.name}` : '下载文件',
        ),
      )
    }

    function MediaReview({ artifact, sessionId }) {
      const { review, audioState, tones = [], bursts = [], notes, bins = [], events = [], transcript = [], frames = [] } = artifact
      const [url, setUrl] = useState('')
      const [video, setVideo] = useState(false)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(false)
      const [time, setTime] = useState(review.startMs)
      const pending = useRef(null)
      const player = useRef(null)
      const target = useRef(0)
      const duration = review.endMs - review.startMs
      const label = ms => formatClock(Math.floor(ms / 1000)) + '.' + String(ms % 1000).padStart(3, '0')
      const percent = ms => Math.max(0, Math.min(100, (ms - review.startMs) / duration * 100)) + '%'
      useEffect(() => () => { pending.current?.abort() }, [sessionId, review])
      useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
      function seek(node) {
        if (!node) return
        node.currentTime = target.current
        void node.play().catch(() => {})
      }
      async function load(showVideo, atMs = review.startMs) {
        const when = Math.max(review.startMs, Math.min(review.endMs - 1, atMs))
        target.current = (when - review.startMs) / 1000
        setTime(when)
        if (url && player.current && video === showVideo && !error) {
          if (player.current.readyState >= 1) seek(player.current)
          return
        }
        pending.current?.abort()
        const controller = new AbortController()
        pending.current = controller
        setLoading(true)
        setError('')
        setUrl('')
        try {
          const response = await fetch(API + voicePath('review', sessionId),
            { credentials: 'same-origin', cache: 'no-store', ...jsonPost({ ...review, video: showVideo }, controller.signal) })
          if (!response.ok || !/^(video\/mp4|audio\/wav)/.test(response.headers.get('content-type') || '')) {
            throw new Error((await response.json().catch(() => null))?.message || '片段读取失败，请重新查看媒体。')
          }
          const audio = await response.blob()
          controller.signal.throwIfAborted()
          setVideo(showVideo)
          setUrl(URL.createObjectURL(audio))
        } catch (err) {
          if (!controller.signal.aborted) setError(err.message)
        } finally {
          if (pending.current === controller) { pending.current = null; setLoading(false) }
        }
      }
      function cue(ms, title, kind, leadMs = 0) {
        return h('button', {
          type: 'button', key: kind + ms, disabled: loading, title: '从原片 ' + label(Math.max(review.startMs, ms - leadMs)) + ' 播放',
          onClick: () => load(kind === 'frame' || (url ? video : review.videoTrack != null), ms - leadMs),
          style: { ...styles.linkButton, display: 'block', textAlign: 'left', fontSize: 11, lineHeight: 1.6,
            maxWidth: '100%', overflowWrap: 'anywhere', whiteSpace: 'normal', marginTop: 4, fontVariantNumeric: 'tabular-nums' },
        }, title)
      }
      const eventNames = {
        Speech: '说话声', Music: '音乐', 'Beep, bleep': '提示音', Applause: '掌声', Laughter: '笑声',
        'Sound effect': '音效', 'Electronic music': '电子音乐', 'Computer keyboard': '键盘', Vehicle: '车辆',
        Dog: '狗叫', 'Speech synthesizer': '合成语音', 'Female speech, woman speaking': '女声',
        'Male speech, man speaking': '男声', Conversation: '交谈声', Narration: '旁白',
        'Narration, monologue': '旁白或独白', 'Child speech, kid speaking': '童声',
        Singing: '歌声', 'Background music': '背景音乐', 'Musical instrument': '乐器',
        'Inside, small room': '小房间内', 'Inside, large room or hall': '大厅内',
        Silence: '静音', Noise: '噪声', Wind: '风声', 'White noise': '白噪声',
        'Environmental noise': '环境噪声', 'Clicking': '咔哒声', 'Alarm': '警报声',
      }
      const rows = events.filter(e => e.labels?.length)
      const toneCue = t => cue(t.startMs, label(t.startMs) + ' – ' + label(t.endMs) + ' · ' + t.hz + ' Hz 稳定音调', 'tone')
      const audioNote = {
        'outside-track': '所选音轨未覆盖这段时间。', 'no-track': '此视频没有音轨。',
        'decode-failed': '所选音轨解码失败。', silent: '所选区间的音轨为静音。',
      }[audioState]

      const control = (title, showVideo) => h('button', {
        style: styles.linkButton, disabled: loading, type: 'button', onClick: () => load(showVideo),
      }, title)
      return h('div', { style: { ...styles.card, marginTop: 8, maxWidth: 480 } },
        h('div', { style: { ...styles.buttonRow, alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 12, fontVariantNumeric: 'tabular-nums' } }, label(review.startMs), ' – ', label(review.endMs)),
          review.videoTrack != null ? control('回看片段', true) : null,
          review.audioTrack != null && !['outside-track', 'decode-failed'].includes(audioState) ? control('回听声音', false) : null,
          url ? h('button', { type: 'button', style: styles.linkButton, onClick: () => { setUrl(''); setTime(review.startMs) } }, '收起播放') : null,
          loading ? h('button', { type: 'button', style: styles.linkButton, onClick: () => pending.current?.abort() }, '取消') : null,
        ),
        bins.length ? h('button', {
          type: 'button', 'aria-label': '点击音量图定位播放', disabled: loading,
          title: '点击任意位置，从对应时间播放',
          style: { position: 'relative', display: 'block', cursor: 'pointer', width: '100%', height: 38,
            margin: '8px 0 4px', background: SOFT, borderRadius: 6, padding: 0, border: 0, overflow: 'hidden' },
          onClick: e => {
            const rect = e.currentTarget.getBoundingClientRect()
            const x = e.detail ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0
            void load(url ? video : review.videoTrack != null, review.startMs + Math.round(duration * x))
          },
        },
          bins.map(({ startMs, endMs, peakDb }) => {
            const height = peakDb == null ? 2 : Math.max(2, Math.min(34, (peakDb + 60) * 0.6))
            return h('span', { key: startMs, style: {
              position: 'absolute', top: '50%', transform: 'translateY(-50%)',
              left: percent(startMs), width: 'max(1px, calc(' + ((endMs - startMs) / duration * 100) + '% - 2px))',
              height, background: BRAND, opacity: startMs <= time && url ? 0.95 : 0.48, borderRadius: 3,
            } })
          }),
          tones.map(t => h('span', { key: 'tone-' + t.startMs, style: {
            position: 'absolute', bottom: 0, height: 3, background: BRAND, left: percent(t.startMs),
            width: 'max(2px, ' + ((t.endMs - t.startMs) / duration * 100) + '%)',
          } })),
          url ? h('span', { style: { position: 'absolute', top: 0, bottom: 0, left: percent(time), background: BRAND, width: 2 } }) : null,
        ) : null,
        bins.length ? h('div', { style: { ...styles.fieldHint, display: 'flex', justifyContent: 'space-between' } },
          h('span', null, '音量变化 · 点击定位'), h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, label(time))) : null,
        audioNote ? h('div', { style: styles.fieldHint }, audioNote) : null,
        h(ListeningResults, { scene: artifact.scene, understanding: artifact.understanding, speakers: artifact.speakers, cue, label }),
        tones.slice(0, 3).map(toneCue),
        url ? h(video ? 'video' : 'audio', {
          controls: true, playsInline: true, src: url, ref: player, style: { display: 'block', maxHeight: 350, width: '100%', marginTop: 7 },
          onLoadedMetadata: e => seek(e.currentTarget),
          onTimeUpdate: e => setTime(review.startMs + Math.min(duration, Math.round(e.currentTarget.currentTime * 1000))),
          onError: () => setError('当前播放器无法解码此片段。'),
        }) : null,
        frames.length || rows.length || transcript.length || bursts.length || tones.length > 3 ? h('details', { style: { marginTop: 7 } },
          h('summary', { style: { ...styles.fieldHint, cursor: 'pointer', userSelect: 'none' } },
            [transcript.length ? '对白 ' + transcript.length + ' 段' : '', rows.length ? '声音线索' : '',
              bursts.length ? '短促峰值 ' + bursts.length + ' 处' : '',
              tones.length > 3 ? '另有 ' + (tones.length - 3) + ' 处稳定音调' : '',
              frames.length ? '画面 ' + frames.length + ' 帧' : ''].filter(Boolean).join(' · ')),
          h('div', { style: { maxHeight: 196, overflowY: 'auto' } },
            transcript.map((s, i) => cue(s.startMs, label(s.startMs) + '  ' + s.text.slice(0, 120) + (s.text.length > 120 ? '…' : ''), 'speech-' + i)),
            tones.slice(3).map(toneCue),
            bursts.length ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } }, '短促峰值 · 提前 0.15 秒播放，方便核对声源') : null,
            bursts.map(b => cue(b.peakAtMs, label(b.peakAtMs) + '  短促峰值 · ' + b.peakDb + ' dBFS', 'burst', 150)),
            rows.length ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } }, '本地声音分类 · 时间为分析区间，分数仅作参考') : null,
            rows.map(e => cue(e.startMs, label(e.startMs) + ' – ' + label(e.endMs) + '  ' +
              e.labels.slice(0, 3).map(item => (eventNames[item.label] || item.label) + ' ' + item.score.toFixed(2)).join(' / '), 'event')),
            frames.length ? h('div', { style: { ...styles.buttonRow, gap: 10, flexWrap: 'wrap' } },
              ...frames.map(s => cue(s.timeMs, '画面 ' + label(s.timeMs), 'frame'))) : null,
          ),
        ) : null,
        notes?.length ? h('div', { style: styles.fieldHint }, notes.join(' ')) : null,
        error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null,
      )
    }

    function AudioToolResult({ toolName, phase, block }) {
      const result = phase === 'result' ? block : null
      const { summary, details } = readToolResult(result)
      return h('div', { style: { ...styles.card, margin: '4px 0', maxWidth: 420 } },
        h('div', { style: styles.cardTitle }, ARTIFACT_TOOLS[toolName]),
        h('div', { style: result?.isError ? styles.inlineError : styles.muted },
          summary || result?.error?.reason || (phase === 'result' ? '任务已结束' : '正在处理…'),
        ),
        details?.error ? h('div', { style: styles.inlineError }, details.error) : null,
        result?.parentCallId && details?.artifact ? h(WorkbenchArtifact, { artifact: details.artifact }) : null,
      )
    }

    const audioArtifacts = {
      kind: 'audio-workbench-artifacts',
      match(event) {
        const data = event.data
        const id = String(data?.turn)
        if (event.type === 'turn/start') return { id, role: 'start' }
        if (event.type === 'tool/call' && Object.hasOwn(ARTIFACT_TOOLS, data?.name)) return { id, role: 'update' }
        if (event.type === 'tool/result' && event.surfaceOp === 'append') return { id, role: 'update' }
        return null
      },
      start(_context, { event }) {
        return { turn: event.data.turn, calls: new Map(), artifacts: [] }
      },
      update({ state }, { event }) {
        if (event.type === 'tool/call') {
          const calls = new Map(state.calls)
          calls.set(String(event.data.callId), event.data.name)
          return { ...state, calls }
        }
        const result = event.data.message
        const callId = String(result?.source?.callId)
        if (!result || !state.calls.has(callId)) return state
        if (state.calls.get(callId) === 'audio_workbench_say') {
          const spokenReply = spokenReplyOf(result)
          if (!spokenReply || state.artifacts.some(item => item.callId === callId)) return state
          return { ...state, artifacts: [...state.artifacts, { callId, spokenReply }] }
        }
        if (state.calls.get(callId) === 'audio_workbench_view' ||
          state.calls.get(callId) === 'audio_workbench_models' && readToolResult(result).details?.review) {
          const data = readToolResult(result).details
          const review = data?.review
          if (!review || typeof review.sourceRef !== 'string' || !Number.isSafeInteger(review.startMs)
            || !Number.isSafeInteger(review.endMs) || state.artifacts.some(item => item.callId === callId)) return state
          const take = (list, limit) => Array.isArray(list) ? list.slice(0, limit) : []
          const here = item => Number.isSafeInteger(item?.startMs) && Number.isSafeInteger(item?.endMs)
            && item.endMs > review.startMs && item.startMs < review.endMs
          const tones = take(data.measurements?.tones, 60).filter(t => here(t) && Number.isFinite(t.hz))
          const bursts = take(data.measurements?.bursts, 24).filter(b => here(b) && Number.isFinite(b.peakDb)
            && Number.isSafeInteger(b.peakAtMs) && b.peakAtMs >= b.startMs && b.peakAtMs < b.endMs)
          const bins = take(data.measurements?.bins, 60).filter(b => here(b) && (b.peakDb == null || Number.isFinite(b.peakDb)))
          const notes = take(data.notes, 12).filter(n => typeof n === 'string')
          const audioState = typeof data.audioState === 'string' ? data.audioState : ''
          const transcript = take(data.transcript?.segments, 160).filter(s => here(s) && typeof s.text === 'string')
          const events = take(data.events?.windows, 30).filter(here).map(e => ({
            ...e, labels: take(e.labels, 4).filter(l => typeof l?.label === 'string' && Number.isFinite(l?.score)),
          }))
          const frames = take(data.frames, 12).filter(s => Number.isSafeInteger(s?.timeMs))
          const listening = value => here(value) && typeof value.summary === 'string' ? {
            startMs: value.startMs, endMs: value.endMs, summary: value.summary.slice(0, 800),
            observations: take(value.observations, 20).filter(row => here(row) && typeof row.text === 'string'),
          } : undefined
          const understanding = listening(data.understanding)
          const shortText = value => typeof value === 'string' ? value.slice(0, 240) : ''
          if (understanding) {
            understanding.model = shortText(data.understanding.model)
            understanding.reviews = take(data.understanding.reviews, 2).filter(here).flatMap(r => {
              const entry = r.failed ? { startMs: r.startMs, endMs: r.endMs, failed: true, error: shortText(r.error) } : listening(r)
              return entry ? [{ ...entry, reason: shortText(r.reason) }] : []
            })
          }
          const item = data.scene
          const rows = (list, max) => take(list, max).filter(r => here(r) && typeof r.text === 'string')
          const scene = here(item) && item.endMs > item.startMs && typeof item.summary === 'string' ? {
            startMs: item.startMs, endMs: item.endMs, summary: item.summary.slice(0, 800), truncated: !!item.truncated,
            timeline: rows(item.timeline, 180).filter(r => typeof r.source === 'string' && Object.hasOwn(evidenceSources, r.source)),
            conflicts: rows(item.conflicts, 64).filter(r => typeof r.status === 'string' && Object.hasOwn(checkStates, r.status)),
            relations: rows(item.relations, 60).map(r => ({
              startMs: r.startMs, endMs: r.endMs, text: shortText(r.text), labels: take(r.labels, 3).map(shortText),
              before: { text: shortText(r.before?.text) }, after: { text: shortText(r.after?.text) },
            })),
          } : undefined
          const speakers = Array.isArray(data.speakers?.turns) ? {
            turns: take(data.speakers.turns, 500).filter(row => here(row) && typeof row.speaker === 'string'),
            overlaps: take(data.speakers.overlaps, 100).filter(row => here(row) && Array.isArray(row.speakers)
              && row.speakers.every(s => typeof s === 'string')),
          } : undefined
          return { ...state, artifacts: [...state.artifacts, { callId, review, audioState, tones, bursts, bins, notes, transcript, events, frames,
            understanding, speakers, scene }] }
        }
        const artifact = readToolResult(result).details?.artifact
        if (!artifact?.downloadUrl || state.artifacts.some((item) => item.downloadUrl === artifact.downloadUrl)) return state
        return { ...state, artifacts: [...state.artifacts, artifact] }
      },
      buildLocationData({ state }, scope, previous) {
        if (scope !== 'turn' || !state?.artifacts.length) return null
        if (previous?.value === state.artifacts) return previous
        return { kind: 'turn', turn: state.turn, key: 'audio-workbench-artifacts', value: state.artifacts }
      },
    }

    function WorkbenchTurnArtifacts({ turn, sessionId }) {
      const artifacts = turn.data.get('audio-workbench-artifacts')
      if (!artifacts?.length) return null
      return h('div', null, artifacts.map(artifact => artifact.spokenReply
        ? h(SpokenReply, { key: artifact.callId, artifact, sessionId })
        : artifact.review ? h(MediaReview, { key: artifact.callId, artifact, sessionId })
          : h(WorkbenchArtifact, { key: artifact.downloadUrl, artifact })))
    }

    function apply(ctx) {
      ctx.effect(() => {
        const runtime = createVoiceRuntime(ctx)
        voiceRuntime = runtime
        return () => runtime.dispose()
      }, 'audio-workbench.voice-runtime')
      // The main slot and navigation entry are root-scoped. No chat tab is required.
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: 'dsh-realvoice',
      }, WorkbenchPage)), 'audio-workbench.main')
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: 'dsh-realvoice', order: 18, label: () => '语音工作台',
      }, WorkbenchIcon)), 'audio-workbench.navigation')
      ctx.inject(['sidebarRightTabs'], mountSidebar)
      ctx.inject(['sessions', 'uiConversation'], mountConversation)
    }

    function WorkbenchIcon({ size = 18 }) {
      return voiceIcon('wave', size)
    }

    function SidebarTabTitle({ useTabInfo }) {
      const { tab } = useTabInfo()
      // Leave room for DSH's close button on the narrow tab chip.
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, letterSpacing: '-0.25px' },
      }, h(WorkbenchIcon, { size: 14 }), tab.title)
    }

    function mountSidebar(ctx) {
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: 'dsh-realvoice',
        kind: 'audio-workbench',
        keepMounted: true,
        priority: 'extension',
        title: () => 'RealVoice',
        guide: [{
          id: 'open',
          order: 12,
          icon: WorkbenchIcon,
          title: () => 'RealVoice · 真声',
          description: () => '设置麦克风和朗读引擎、合成语音、回听与校对录音',
        }],
      }), 'audio-workbench.sidebar-type')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: 'dsh-realvoice',
      }, SidebarTabTitle)), 'audio-workbench.sidebar-title')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: 'dsh-realvoice',
        inject: (sessionId) => ({ sessionId }),
      }, SessionPanel)), 'audio-workbench.sidebar-body')
    }

    function mountConversation(ctx) {
      // Leave the single activity slot to DSH's draft-only dictation.
      for (const [name, Component] of [
        ['conversation.input.right', ConversationButton],
        ['conversation.input.dock', ConversationDock],
      ]) {
        ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({
          name, id: 'dsh-realvoice-conversation', order: 30,
          inject: sessionId => ({ sessionId }),
        }, props => h(Component, { key: props.sessionId, sessionId: props.sessionId }))), 'audio-workbench.' + name)
      }

      ctx.effect(() => ctx.slots.inject('tool.call.toolview', function* () {
        for (const key of Object.keys(ARTIFACT_TOOLS)) {
          yield ctx.slots.register({ name: 'tool.call.toolview', key }, AudioToolResult)
        }
      }), 'audio-workbench.tool-results')

      ctx.uiConversation.events.register(audioArtifacts)
      ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
        name: 'conversation.chat.turnTail',
        id: 'dsh-realvoice-artifacts',
        inject: sessionId => ({ sessionId }),
      }, WorkbenchTurnArtifacts)), 'audio-workbench.turn-artifacts')
    }

    return {
      inject: ['slots', 'connection'],
      apply,
    }
  },
})
