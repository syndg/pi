# Fullscreen terminal selection: OpenCode 1.18.1 and Claude Code 2.1.220

## Conclusion

Neither program leaves ordinary drag selection to the terminal by default.

| CLI | DEC 1049 alternate screen | Mouse reporting | Transcript scrolling | Default drag selection |
| --- | --- | --- | --- | --- |
| OpenCode 1.18.1 | Yes | Enables 1000, 1002, 1003, and 1006 | OpenTUI `ScrollBox` internal viewport | Renderer-owned selection; OpenCode copies it on mouse-up |
| Claude Code 2.1.220 | Yes | Enables 1000, 1002, 1003, and 1006 | Internal transcript viewport | Application-owned selection, confirmed by its repaint after an injected SGR drag |

Consequently, their full-height presentation is not evidence that DEC 1049 or an internal viewport inherently prevents selection. The alternate screen confines terminal-owned selection to the active screen and removes normal primary-screen scrollback, but mouse reporting makes an unmodified drag application input. Terminal-owned selection is then available only through an outer terminal/multiplexer's mouse-bypass modifier (commonly Shift, but terminal-dependent).

For Pi's requested behavior—drag-highlight text only inside the fullscreen transcript viewport, without automatic clipboard writes—the closest model is Claude Code:

1. Keep DEC 1049 and mouse reporting so wheel, scrollbar, and drag events continue reaching Pi.
2. Track drag endpoints in Pi's rendered transcript coordinates and clamp them to the transcript viewport.
3. Repaint the selected cells with a selection style and retain that visual selection after mouse release.
4. Do not write selected text to the clipboard as a mouse-up side effect.

This is application-owned selection. If terminal-owned selection is preferred instead, Pi must disable mouse reporting, which gives up unmodified mouse interactions inside the TUI.

## Test environment and provenance

- OpenCode executable initially reported `1.18.1` from `/Users/syndg/.opencode/bin/opencode`.
- Claude executable reported `2.1.220 (Claude Code)` from `/Users/syndg/.local/bin/claude`.
- `tmux -V` reported `tmux 3.7`.
- OpenCode source was inspected at `/Volumes/External/Coding/opencode`, commit `f62ba5eb865898d515270ab31a11cbcbbb8d5ff6`.
- The checkout's package manifest currently says `1.15.13`, so source citations below describe the current requested checkout rather than claiming it is the exact 1.18.1 release tree: `/Volumes/External/Coding/opencode/packages/opencode/package.json:1-5`.
- The checkout pins `@opentui/core`, `@opentui/keymap`, and `@opentui/solid` to `0.3.1`: `/Volumes/External/Coding/opencode/package.json:41-43`; the resolved core entry and integrity are in `/Volumes/External/Coding/opencode/bun.lock:1774`.

No paid model prompt was submitted during the Claude startup/selection captures. Claude was started with `--safe-mode`; the viewport exercise used its local `!` shell mode only.

## Raw PTY capture method

Each CLI was run in a fresh, isolated 100×30 tmux server. `pipe-pane` captured bytes written by the process to the pane before terminal display, while `capture-pane` recorded the rendered screen:

```bash
tmux -L "$socket" -f /dev/null new-session -d -s capture -x 100 -y 30 \
  -c /Volumes/External/Coding/pi-mono-fullscreen
tmux -L "$socket" pipe-pane -t capture:0.0 -o "cat > '$raw'"
tmux -L "$socket" send-keys -t capture:0.0 \
  "exec env TERM=tmux-256color $command" Enter
sleep 8
tmux -L "$socket" capture-pane -t capture:0.0 -p -S - > "$screen"
tmux -L "$socket" pipe-pane -t capture:0.0
tmux -L "$socket" kill-server
```

Commands were:

```bash
/Users/syndg/.opencode/bin/opencode
/Users/syndg/.local/bin/claude --safe-mode
```

Capture identities:

- OpenCode: 15,111 bytes, SHA-256 `9cae9f9d62974ba90c942637d5ebbcc62d8d66f36a1961b87c455510ba8acc0f`; its rendered status line showed `1.18.1`.
- Claude: 4,056 bytes, SHA-256 `12097189c19031e91d29d3a138e947afd3cde6553609f347038909fd5a4f36ec`; its rendered header showed `Claude Code v2.1.220`.

The relevant startup subsequence was identical in both streams:

```text
ESC [ ? 1049 h
...
ESC [ ? 1000 h
ESC [ ? 1002 h
ESC [ ? 1003 h
ESC [ ? 1006 h
```

Exact zero-based byte offsets:

| Sequence | OpenCode | Claude |
| --- | ---: | ---: |
| `ESC[?1049h` | 1223 | 1027 |
| `ESC[?1000h` | 1246 | 1058 |
| `ESC[?1002h` | 1254 | 1066 |
| `ESC[?1003h` | 1262 | 1074 |
| `ESC[?1006h` | 1270 | 1082 |

Thus both enter the alternate screen and request normal tracking (1000), button-event tracking (1002), any-event tracking (1003), and SGR coordinates (1006). The modes were found by parsing the raw captures with:

```bash
LC_ALL=C perl -ne \
  'while(/\e\[\?([0-9;]+)([hl])/g){print "$1$2\n"}' capture.raw \
  | sort | uniq -c
```

## OpenCode

### Alternate screen and mouse reporting

OpenCode's renderer config sets `useMouse` from a default-on `mouse` option and does not override OpenTUI's screen mode: `/Volumes/External/Coding/opencode/packages/opencode/src/cli/cmd/tui/app.tsx:131-151`. The user-facing schema explicitly describes mouse capture as default true: `/Volumes/External/Coding/opencode/packages/opencode/src/cli/cmd/tui/config/tui-schema.ts:73-87`.

For dependency verification, the lockfile-resolved package was unpacked with:

```bash
npm pack @opentui/core@0.3.1 --pack-destination /tmp
tar -xzf /tmp/opentui-core-0.3.1.tgz -C /tmp/opentui-core-0.3.1 --strip-components=1
```

The distributed package identifies its official repository and version in `package.json:1-14`. Its bundled renderer defaults an omitted `screenMode` to `"alternate-screen"` in `index-jx0p1c2f.js:21937-21954`. The runtime capture confirms the resulting 1049 and mouse DECSET output from the actual 1.18.1 executable.

### Internal viewport, not native scrollback

The session transcript is a `ScrollBoxRenderable`, stored as `scroll`, with application commands calling `scrollBy`/`scrollTo` for page, line, half-page, first, and last navigation: `/Volumes/External/Coding/opencode/packages/opencode/src/cli/cmd/tui/routes/session/index.tsx:310-315` and `:739-817`. The transcript is rendered inside `<scrollbox>` with sticky-bottom behavior: the same file at `:1137-1157`, closed at `:1253`.

That is an internal viewport. Combined with DEC 1049, OpenCode is not using the terminal's primary-screen scrollback for transcript history.

### Selection is renderer-owned and auto-copied

OpenCode explicitly integrates OpenTUI selection:

- It intercepts selection keys and wires renderer selection to clipboard: `/Volumes/External/Coding/opencode/packages/opencode/src/cli/cmd/tui/app.tsx:425-448`.
- The root box calls `Selection.copy(renderer, toast)` on mouse-up: the same file at `:1063-1077`.
- `Selection.copy` gets renderer-selected text, writes it to the clipboard, and clears renderer selection: `/Volumes/External/Coding/opencode/packages/opencode/src/cli/cmd/tui/util/selection.ts:26-42`.
- OpenTUI itself starts, updates, and finishes selection from mouse down/drag/up in the distributed `index-jx0p1c2f.js:24155-24187`.

Therefore OpenCode's convenient unmodified drag behavior is not ordinary terminal-owned selection. Disabling application auto-copy alone would still leave OpenTUI owning the drag while mouse reporting remains active.

## Claude Code

### Alternate screen and mouse reporting

Claude is closed-source, so the controlling evidence is first-party executable behavior. The 2.1.220 raw startup stream contains one enable of each of 1049, 1000, 1002, 1003, and 1006 at the offsets listed above. This directly confirms that Claude's default full-height UI enters the alternate screen and captures unmodified mouse input.

### Internal viewport, not native scrollback

A no-model viewport exercise used Claude's documented local shell mode (the `?` help panel says `! for shell mode`):

```text
!seq 1 80
```

At 80×24, the initial rendered tail showed rows 66–80. Sending tmux `PageUp` changed the visible range to 58–75 and displayed:

```text
Jump to bottom: fn+↓ to scroll
tmux detected · scroll with PgUp/PgDn · or add 'set -g mouse on' to ~/.tmux.…
```

Injecting six SGR wheel-up reports then changed the visible range to 50–67 and displayed `Jump to bottom (click) ↓`. Since the process remained in the alternate screen and repainted earlier transcript rows while the prompt stayed anchored, this is an application-managed transcript viewport, not primary-screen native scrollback.

The injected wheel report was:

```bash
tmux -L "$socket" send-keys -t capture:0.0 -l $'\033[<64;40;10M'
```

### Drag selection is application-owned

A separate startup-only capture injected a left-button down and drag, without release or a prompt:

```bash
tmux -L "$socket" send-keys -t capture:0.0 -l $'\033[<0;5;3M'
tmux -L "$socket" send-keys -t capture:0.0 -l $'\033[<32;65;3M'
```

Claude then emitted a repaint containing `ESC[48;5;66m` at byte 3834, visibly applying a selection background across its “Tips for getting started” row. The 3,990-byte drag capture has SHA-256 `d66a19e6ab704b9c80734d97d02762dcedef9f9e4d5e82b2e01456e573241336`.

A terminal-owned selection is drawn by the terminal emulator and does not cause the child process to emit styled replacement cells. Claude receiving SGR mouse input and emitting the selection-highlight repaint therefore confirms application-owned selection. Ordinary terminal selection still requires the outer terminal/tmux bypass modifier while Claude's mouse modes are active.
