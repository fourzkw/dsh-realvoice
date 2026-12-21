window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const API = '/api/audio-workbench'
    const VERSION = '0.29.0'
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

    // DSH registers each sibling chunk on first use. Share its React components
    // across the sidebar and main workspace, while keeping their hook state local.
    const sections = {
      workbench: () => require.async('./client.workbench.js'),
      settings: () => require.async('./client.settings.js'),
      models: () => require.async('./client.models.js'),
      recordings: () => require.async('./client.recordings.js'),
      review: () => require.async('./client.review.js'),
      tts: () => require.async('./client.tts.js'),
      voices: () => require.async('./client.voices.js'),
      voice: () => require.async('./client.voice.js'),
    }
    const loaded = new Map()
    async function loadSection(name) {
      if (loaded.has(name)) return
      const chunk = await sections[name]()
      if (!loaded.has(name)) loaded.set(name, chunk.create({
        React, h, API, VERSION, SAMPLE_RATE, MAX_IMPORT_BYTES, MAX_RECORDING_MS, MAX_SIZE_LABEL,
        MAX_DURATION_LABEL, TOO_LARGE_MESSAGE, TOO_LONG_MESSAGE, SPEEDS, LANGUAGES, INK, MUTED, LINE,
        LINE_STRONG, CARD, BRAND, LINK, DANGER, SUCCESS, SUCCESS_BG, styles, iconGear, iconRefresh,
        useSection, PageTabs, forUse, engineChoices, followUnavailable, cloudTransfers, confirmCloudUse,
        voiceName, voiceLanguage, voiceLabel, VoiceSelect, VoiceToggle, twoColumns, voiceGrid,
        useEngineCatalog, callModes, clipSeconds, SettingsCard, StatusBadge, useGlobalProfile, aboutRow,
        ListeningResults, request, encodeWav, describeError, progressBar, statusLabel, displayText,
        formatDuration, formatClock, formatBytes, formatDate, voiceRuntime, voicePath, jsonPost,
        requestKey, useConversation, voiceIcon, VoiceMeter, VoiceControls, voiceStatus,
      }))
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

    function Panel(props) {
      const { components, placeholder } = useSection('workbench')
      return components ? h(components.Workspace, props) : placeholder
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
      const [voice, state] = useConversation()
      const [error, setError] = useState('')
      useEffect(() => {
        let live = true
        void voice.profile().catch(err => { if (live) setError(err.message) })
        return () => { live = false }
      }, [voice])
      return { voice, settings: state.profile?.settings, error, setError }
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
