# Claude Code 2.1.220, Herdr 0.7.5, and fullscreen selection

## Executive conclusion

Claude Code's apparent “selection works inside fullscreen Herdr” behavior is **not Herdr selecting Claude's text**.

It is a two-stage integration:

1. **Claude owns the drag.** Claude enables SGR mouse reporting, receives press/move/release reports from Herdr, maintains and paints its own selection, and on release emits OSC 52 clipboard writes.
2. **Herdr transports the clipboard write.** Because the pane requested mouse reporting, Herdr forwards the mouse gesture and suppresses its own selection. It later parses Claude's child OSC 52, turns it into a `ClipboardWrite`, and forwards/writes it at the local client.

This preserves both Claude's internal fullscreen wheel scrolling and unmodified drag-to-copy. Herdr's own `[ui].copy_on_select = true` does not select text in this path; Claude's `/config` independently reports `Copy on select true` and `Auto-scroll true`.

**Recommendation for Pi:** keep fullscreen mouse reporting enabled by default, implement Pi-owned transcript selection, and emit a plain BEL-terminated OSC 52 write on a completed drag. Do not switch fullscreen mouse reporting off merely to expose Herdr/terminal-owned selection, and do not stop at visual highlighting without a clipboard write. A native-only clipboard call also does not reproduce the nested Herdr path.

## Ownership: the three mechanisms

| Mechanism | Receives SGR drag | Paints highlight | Initiates clipboard write | Keeps Pi/Claude internal wheel scrolling |
| --- | --- | --- | --- | --- |
| **(a) Terminal- or Herdr-owned selection** | Outer terminal/Herdr; pane app does not receive it | Outer terminal/Herdr | Outer terminal/Herdr | No general guarantee; the pane app cannot consume the same unmodified wheel/drag stream |
| **(b) Claude-owned selection** | Claude | Claude, by repainting selected cells | Claude emits OSC 52 on release | Yes |
| **(c) Herdr interpreting pane OSC 52** | N/A; this is transport, not selection | Herdr may show a clipboard toast, but does not select pane text | Herdr converts child OSC 52 into `ClipboardWrite` and writes/forwards it locally | N/A |

The working Claude+Herdr result is **(b) followed by (c)**. Calling it “Herdr copy-on-select” conflates the selection owner with the clipboard transport.

## Provenance and versions

Experiments ran on macOS from `/Volumes/External/Coding/pi-mono-fullscreen` without a natural-language Claude prompt or model call. Claude was started with `--safe-mode`; the only transcript population command was Claude's local shell form `!seq 1 80`.

```bash
command -v claude herdr tmux node
claude --version
herdr --version
tmux -V
node --version
git rev-parse HEAD
```

Observed:

```text
/Users/syndg/.local/bin/claude
/Users/syndg/.local/bin/herdr
/opt/homebrew/bin/tmux
/Users/syndg/.nvm/versions/node/v24.15.0/bin/node
2.1.220 (Claude Code)
herdr 0.7.5
tmux 3.7
v24.15.0
d91538e581c079e60491577d5c467d10aa1144dd
```

Herdr's first-party source was inspected from [its official repository](https://github.com/ogulcancelik/herdr) at exact tag `v0.7.5`, commit `ef4c23f5775bb8cfec05f05d0844226ff959a07a`, in `/tmp/herdr-selection-v075`. Claude Code is closed-source, so claims about Claude are limited to executable behavior and its own `/config` UI.

### Capture identities

| ID | Artifact | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| C1 | Claude direct PTY release capture | 4,286 | `fe904700726228288e1bc0ce95393537f64b2232dca78cea50ea8357cc21058d` |
| C2 | Claude `/config` rendered screen | 2,932 | `8bb889c74396d9dec870a00dc42c75e717d8e8f4168b3ccb7b0c1038d73a3bf1` |
| H1 | Herdr + mouse-reporting probe raw outer stream | 5,236 | `b31c52ea3037c8ec22fbc26ea9874392796acb856ac19cfae6d97c967ae17265` |
| H2 | Mouse-reporting probe child input log | 457 | `9224b4dd26b4db682262ab984a35a34b6e88991855115df8e1614351520c3336` |
| H3 | Herdr + non-mouse probe raw outer stream | 7,385 | `0e0c6969b620ebc894ed94c90f7a0406b57ba3293e3904744376b318c9f0b5f9` |
| H4 | Herdr + OSC 52 probe raw outer stream | 3,079 | `16c1fe1dc51e049cd50e0995422380519f1a0331e7e8a55424a4c517ab054ead` |
| H5 | Herdr + Claude selection prefix | 7,737 | `8aaddad0a0f8a26adf9a544f084c12fe4be5293560fa96679261d6cab0b64c41` |
| H6 | Herdr + Claude screen before wheel-up | 850 | `1dc29c6ccdb915291f0cd3804ccc761e246ebda2692db7fc2376f151cce3257c` |
| H7 | Herdr + Claude screen after six wheel-ups | 908 | `2af18246b2866efa5521372802a601dcfa6a22d77592843723005a651339bb12` |
| H8 | `herdr --default-config` | 13,390 | `eb2f47ff41ddca96dfd32da73c68a866428e5c4504b43ab41e3852ce859bf6f8` |

The captures were made with isolated tmux servers and `pipe-pane`, which records bytes written by the pane process before tmux renders them:

```bash
tmux -L "$socket" -f /dev/null new-session -d -s exp -x 100 -y 30 -c "$PWD" "$wrapper"
tmux -L "$socket" pipe-pane -t exp:0.0 -o "cat > '$raw'"
sleep 7
tmux -L "$socket" capture-pane -t exp:0.0 -p > "$screen"
```

The direct Claude pane command was:

```bash
unset HERDR_SOCKET_PATH HERDR_CLIENT_SOCKET_PATH HERDR_ENV \
  HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_STARTUP_CWD
exec env TERM=tmux-256color /Users/syndg/.local/bin/claude --safe-mode
```

The shell running this research was itself Herdr-managed, so isolated Herdr experiments explicitly removed inherited pane identity and used a temporary home/socket rather than touching the user's running Herdr server:

```bash
unset HERDR_SOCKET_PATH HERDR_CLIENT_SOCKET_PATH HERDR_ENV \
  HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_STARTUP_CWD
exec env HOME=/tmp/herdr-research-home \
  HERDR_CONFIG_PATH=/tmp/herdr-research-config/experiment.toml \
  PATH="$PATH" TERM="$TERM" \
  /Users/syndg/.local/bin/herdr --no-session
```

After Herdr opened its shell, probes or Claude were entered with:

```bash
exec python3 /tmp/herdr_mouse_probe.py mouse /tmp/herdr-exp-mouse.log
exec python3 /tmp/herdr_mouse_probe.py none /tmp/herdr-exp-none.log
exec python3 /tmp/herdr_mouse_probe.py osc52 /tmp/herdr-exp-osc.log
exec /Users/syndg/.local/bin/claude --safe-mode
```

Clipboard experiments first saved `pbpaste`, installed a unique sentinel with `pbcopy`, checked the resulting bytes with `pbpaste | xxd -g1`, and restored the original clipboard afterward.

## Protocol facts

XTerm's controlling specification says:

- DECSET 1002 is button-event tracking and reports motion while a button is down; motion adds 32 to the event code.
- DECSET 1003 additionally reports motion with no button down.
- DECSET 1006 changes reports to `CSI < Cb ; Px ; Py M` for press and a final lowercase `m` for release.
- OSC 52 uses base64 selection data; selector `c` denotes the clipboard.

Primary specification: [XTerm Control Sequences — Button-event tracking, Any-event tracking, SGR (1006), and OSC 52](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html). The locally captured text is at `/tmp/xterm-ctlseqs.txt:3019-3045`, `:3077-3097`, and `:2119-2143`.

The installed tmux 3.7 manual says `set-clipboard external` accepts an application's clipboard sequence only for forwarding to the terminal, while `on` also creates a tmux buffer and `off` accepts neither (`/tmp/tmux-man.txt:1949-1958`). The isolated tmux servers reported:

```bash
tmux -L claude_direct show-options -gv set-clipboard
# external
```

## Claude executable evidence

### It requests fullscreen and mouse reporting

In C1, the first startup occurrences were:

| Bytes | Zero-based offset |
| --- | ---: |
| `ESC[?1049h` | 716 |
| `ESC[?1000h` | 747 |
| `ESC[?1002h` | 755 |
| `ESC[?1003h` | 763 |
| `ESC[?1006h` | 771 |

Thus Claude enters the alternate screen and requests normal, button-motion, any-motion, and SGR mouse reporting.

### Exact press, move, and release experiment

No prompt was submitted. The drag was injected directly into Claude's PTY:

```bash
tmux -L "$socket" send-keys -t exp:0.0 -l $'\033[<0;5;3M'
sleep 0.2
tmux -L "$socket" send-keys -t exp:0.0 -l $'\033[<32;65;3M'
sleep 0.2
tmux -L "$socket" send-keys -t exp:0.0 -l $'\033[<0;65;3m'
```

Decoded:

```text
ESC[<0;5;3M       left press at column 5, row 3
ESC[<32;65;3M     left-button motion at column 65, row 3
ESC[<0;65;3m      left release at column 65, row 3
```

After motion, C1 contains `ESC[48;5;66m` at offset 3,836 and a repaint of the selected cells. Terminal-owned selection cannot cause the child to emit a styled repaint, so Claude owns the selection.

### Release produces OSC 52, not merely a highlight

C1 contains two OSC 52 writes at offsets 3,992 and 4,092. Both have selector `c`, an 84-byte base64 payload, and decode to the same 61-code-point/63-byte UTF-8 selection:

```text
'                                                 │ Tips for g'
```

Exact payload:

```text
ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIOKUgiBUaXBzIGZvciBn
```

The first sequence is plain OSC 52:

```text
ESC ] 52 ; c ; <payload> BEL
```

The second is the same OSC nested in tmux passthrough framing:

```text
ESC P tmux ; ESC ESC ] 52 ; c ; <payload> BEL ESC \
```

Claude then painted `copied 61 chars to clipboard` at offset 4,225. The clipboard contained the decoded selection. The duplicate forms are a compatibility strategy; the important Herdr requirement is that a **plain** OSC 52 remains present for Herdr's pane parser.

### Claude's own setting controls copy-on-select

A local `/config` screen in C2 visibly reports:

```text
Copy on select    true
Auto-scroll       true
```

See C2 lines 30-31. This is direct first-party executable UI evidence. It explains why release writes OSC 52 even though Herdr is not selecting.

## Herdr first-party configuration and schema evidence

`herdr --default-config` says:

```toml
[ui]
# Capture mouse input for Herdr's mouse UI.
# Set false to let the terminal handle normal clicks, such as Cmd-clicking URLs.
# Pane apps like lazygit and btop can still receive mouse when they request it.
# mouse_capture = true

# Automatically copy text selected by mouse drag.
# Set false to keep drag selection visible without copying; double-click still copies a word.
# copy_on_select = true
```

This is also the literal first-party text in `/tmp/herdr-selection-v075/src/main.rs:267-274`. The typed schema declares both booleans and documents both defaults at `src/config/model.rs:775-800`; `UiConfig::default()` sets each to true at `:991-1002`; first-party tests verify default-on and parsing at `:1426-1449`.

Herdr validates rather than silently accepting invented ownership settings:

```bash
HERDR_CONFIG_PATH=/tmp/herdr-research-config/valid.toml herdr config check
# config: ok

HERDR_CONFIG_PATH=/tmp/herdr-research-config/unknown.toml herdr config check
# config: issues found
# unknown config key ui.selection_owner; ignoring key

HERDR_CONFIG_PATH=/tmp/herdr-research-config/bad-type.toml herdr config check
# config: issues found
# ... invalid type: string "yes", expected a boolean; using defaults
```

There is no Herdr configuration switch that makes Herdr and a mouse-reporting pane app co-own the same left drag. `copy_on_select` applies only when Herdr has a Herdr selection to copy.

## Herdr black-box routing experiments

The isolated experiment config used the documented defaults explicitly and hid unrelated chrome:

```toml
onboarding = false

[terminal]
default_shell = "/bin/bash"
shell_mode = "non_login"

[ui]
mouse_capture = true
copy_on_select = true
sidebar_start_collapsed = true
sidebar_collapsed_mode = "hidden"
hide_tab_bar_when_single_tab = true
pane_borders = false
pane_gaps = false
```

The child probe printed known rows, entered raw mode, and in mouse mode emitted:

```python
out(b"\x1b[?1049h\x1b[2J\x1b[H")
out(b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h")
# select()/os.read() then logged every input chunk as hex
```

### Mouse-reporting child: Herdr forwards and does not select

The same host reports were injected:

```bash
tmux -L herdr_exp_mouse send-keys -t exp:0.0 -l $'\033[<0;5;3M'
tmux -L herdr_exp_mouse send-keys -t exp:0.0 -l $'\033[<32;20;3M'
tmux -L herdr_exp_mouse send-keys -t exp:0.0 -l $'\033[<0;20;3m'
```

H2 recorded the exact bytes in the child PTY:

```text
IN len=9  hex=1b5b3c303b353b334d       repr=b'\x1b[<0;5;3M'
IN len=11 hex=1b5b3c33323b32303b334d   repr=b'\x1b[<32;20;3M'
IN len=10 hex=1b5b3c303b32303b336d     repr=b'\x1b[<0;20;3m'
```

The clipboard retained `MOUSE_CHILD_SENTINEL`; Herdr logged no `copied selection to clipboard`. This directly shows that `[ui].copy_on_select = true` does not copy a mouse-reporting child's drag.

The source matches the observation. On press, Herdr first calls `forward_pane_mouse_button`; success clears Herdr selection and returns (`src/app/input/mouse.rs:622-648`). Drag and release do the same (`:674-686`, `:813-845`). The encoding helper translates host coordinates to pane-relative coordinates and sends the bytes to the pane (`:1625-1648`); wheel routing likewise prefers a pane mouse report (`:1674-1730`). A first-party regression test asserts exact forwarded down, drag, and lowercase-`m` release bytes and asserts that Herdr has no selection (`src/app/input/terminal.rs:942-993`).

### Non-mouse child: Herdr owns copy-on-select

The same probe without DECSET mouse modes received no mouse bytes. Dragging from `(5,3)` to `(20,3)` copied:

```text
E ROW 03 | abcde
```

The outer stream painted those cells with `38;5;15;48;2;24;24;37m`, then removed the highlight on release and displayed Herdr's `copied to clipboard` toast. The isolated log contained:

```text
INFO herdr::app::actions: copied selection to clipboard
```

This is mechanism (a), specifically **Herdr-owned** selection. Source release handling invokes `copy_selection` only when Herdr has a selection and `copy_on_select` is true (`src/app/input/mouse.rs:813-833`). `copy_selection` extracts Herdr's terminal cells, requests a clipboard write, logs the quoted message, and clears selection (`src/app/actions.rs:2182-2206`). With `copy_on_select = false`, Herdr instead finalizes and retains its highlight; first-party tests cover both behaviors (`src/app/input/terminal.rs:469-507`, `:551-590`).

If `mouse_capture = false` and the pane does not request mouse, the outer terminal may own ordinary drag selection instead. That is still mechanism (a), not application-owned selection, and is terminal-dependent.

## Herdr as OSC 52 interpreter

### Synthetic pane OSC 52

A child emitted only this 32-byte sequence:

```text
ESC]52;c;SEVSRFJfT1NDNTJfUFJPQkU=BEL
```

The payload decodes to `HERDR_OSC52_PROBE`. Under Herdr:

- the macOS clipboard became exactly `HERDR_OSC52_PROBE`;
- H4's outer stream contained **zero OSC 52 sequences**;
- no Herdr text selection existed.

The lack of outer OSC is expected locally: Herdr consumed the pane OSC and used its local platform clipboard path. On SSH/WSL, its client path may re-emit OSC 52 instead.

The v0.7.5 implementation is explicit:

1. `Osc52Forwarder` reconstructs BEL- or ST-terminated OSC from raw PTY chunks and bounds the body at 256 KiB (`src/pane/osc.rs:317-395`).
2. It accepts `52;c;<base64>` and `52;;<base64>`, rejects queries and invalid base64 (`:736-750`; tests at `:1402-1464`).
3. Pane byte processing drains these writes (`src/pane/terminal.rs:1032-1065`).
4. The pane actor queues `AppEvent::ClipboardWrite` (`src/pane.rs:1755-1783`).
5. Thin-client documentation says it forwards server OSC 52 writes (`src/client/mod.rs:1-13`); `forward_clipboard` decodes and calls the local clipboard writer (`:1931-1949`).
6. The local writer prefers native platform clipboard access, but uses BEL-terminated OSC 52 for SSH/WSL or native failure (`src/selection.rs:266-269`, `:304-333`).

### Actual Claude inside Herdr

An isolated Herdr launched the real `claude --safe-mode`. A pane-row drag was injected:

```bash
tmux -L herdr_claude2 send-keys -t exp:0.0 -l $'\033[<0;1;2M'
tmux -L herdr_claude2 send-keys -t exp:0.0 -l $'\033[<32;30;2M'
tmux -L herdr_claude2 send-keys -t exp:0.0 -l $'\033[<0;30;2m'
```

Observed in H5:

- Claude repainted the selected header cells with `48;5;66`.
- Claude displayed `copied 30 chars to clipboard`.
- Herdr displayed a separate `copied to clipboard` toast.
- The clipboard became the exact 30-code-point selection ` ▐▛███▜▌   Claude Code v2.1.22` (44 UTF-8 bytes).
- The captured outer Herdr stream contained zero OSC 52 sequences.
- Herdr did not emit its `copied selection to clipboard` log message.

This end-to-end capture distinguishes all responsibilities: Claude selected and produced OSC 52; Herdr consumed that pane OSC, wrote the clipboard, and showed transport feedback.

## Fullscreen wheel scrolling survives

Inside the same Herdr/Claude instance, transcript rows were generated without a model call:

```bash
tmux -L herdr_claude2 send-keys -t exp:0.0 -l '!seq 1 80'
tmux -L herdr_claude2 send-keys -t exp:0.0 Enter
```

The bottom screen H6 showed rows 60-80. Six pane-positioned wheel-up reports were then injected:

```bash
for i in 1 2 3 4 5 6; do
  tmux -L herdr_claude2 send-keys -t exp:0.0 -l $'\033[<64;40;10M'
  sleep 0.1
done
```

H7 showed rows 55-77 plus `1 new message (click) ↓`, while the editor remained docked. This is Claude's application-managed transcript viewport responding to forwarded SGR wheel reports, not terminal scrollback. It coexists with Claude-owned selection because both gestures are routed to the same pane app.

## Likely end-to-end architecture

```text
physical mouse
  │
  ▼
outer terminal emits SGR mouse to Herdr
  │
  ▼
Herdr pane state says Claude requested mouse reporting
  ├─ re-encode pane-relative wheel ───────────────► Claude internal viewport scroll
  └─ re-encode pane-relative press/move/release ─► Claude selection model
                                                    │
                                                    ├─ repaint selected cells
                                                    └─ release: OSC 52 + Claude toast
                                                         │
                                                         ▼
Herdr pane OSC parser → AppEvent::ClipboardWrite
  │
  ▼
local Herdr client → native clipboard, or OSC 52 fallback → Herdr toast
```

At no point in this path does Herdr create a `Selection` for Claude's dragged text. Herdr's own `copy_on_select` remains true but dormant for that gesture.

## What the current Pi worktree does

At research time, Pi's fullscreen foundation already had the right input transport:

- `ProcessTerminal` emits `ESC[?1049h` for fullscreen and `ESC[?1002h ESC[?1006h` for fullscreen mouse (`packages/tui/src/terminal.ts:19-20`, `:166-191`, `:203-213`). DECSET 1002 is sufficient for drag motion while a button is held; 1003 is not required for selection.
- `parseSgrMouse` distinguishes press, motion, wheel, and lowercase-`m` release and produces zero-based coordinates (`packages/tui/src/mouse.ts:1-36`).
- Fullscreen input already routes wheel, scrollbar, jump-to-bottom, and left drag (`packages/tui/src/tui.ts:938-1016`).

There are concurrent uncommitted changes in the working tree. Those changes add viewport-local visual selection and deliberately document “no clipboard side effect,” while changing `terminal.fullscreenMouse`'s default from true to false (`packages/tui/src/tui.ts:302-449`, `:938-1016`; `packages/coding-agent/src/core/settings-manager.ts:1145-1149`; `packages/coding-agent/docs/settings.md:179-187`). The selection is rendered by inversion but no selected text is extracted and no OSC 52 is emitted.

That state supports two incomplete choices:

- default mouse off: Herdr/terminal selection can work, but Pi loses its unmodified fullscreen wheel, scrollbar, and click path;
- mouse on: Pi scrolling and visual selection work, but Herdr copy-on-select does nothing because Pi requested mouse and Pi emits no clipboard request.

Pi's existing general `copyToClipboard()` is native-first and emits OSC 52 only for remote sessions or native failure (`packages/coding-agent/src/utils/clipboard.ts:20-33`, `:49-76`, `:143-149`). That policy is sensible for `/copy`, but a native-only successful write is not the ideal pane integration primitive: it bypasses Herdr's pane OSC transport, remote client clipboard, and clipboard toast.

## Options and tradeoffs for Pi

| Option | Advantages | Costs |
| --- | --- | --- |
| Disable fullscreen mouse and rely on terminal/Herdr selection | Minimal Pi code; native terminal semantics | Gives up Pi wheel/scrollbar/click handling; selection may include dock/chrome; behavior varies by terminal/multiplexer; not Claude-like |
| Pi-owned visual selection, no copy | Retains scrolling; useful persistent highlight | Herdr `copy_on_select` cannot fire; users see a selection that does not copy; unlike Claude's default |
| Pi-owned selection + native clipboard call | Retains scrolling and copies locally | Bypasses Herdr's client forwarding; wrong ownership boundary for remote/nested operation; no Herdr transport feedback |
| **Pi-owned selection + plain OSC 52 on release** | Retains scrolling; works through Herdr; matches Claude's architecture; terminal can mediate clipboard permissions | Requires robust cell-to-text extraction; OSC 52 may be disabled by terminal policy; payload must be bounded |
| Emit only tmux-wrapped OSC 52 | Can bypass some tmux configurations | Herdr's raw pane parser recognizes plain OSC, not OSC hidden only inside DCS; unsafe as the sole form when `TMUX` leaks through Herdr |

## Recommended Pi implementation

### 1. Preserve application mouse ownership

Keep `terminal.fullscreenMouse` defaulting to `true` for fullscreen. Continue enabling 1002 + 1006. Retain an explicit setting to turn it off for users who prefer outer terminal selection and accept loss of mouse scrolling.

Do not treat Herdr presence as a reason to disable mouse tracking. Herdr's source and the probe prove that pane-requested mouse reporting is the supported forwarding seam.

### 2. Make selection a real TUI model, not only a style overlay

Keep the current viewport clamping ideas:

- begin only on transcript cells;
- give scrollbar, jump-to-bottom, overlay, and dock interactions precedence;
- track anchor/focus in displayed cell coordinates;
- handle reverse drags and wide graphemes;
- clear or remap selection on viewport scroll, resize, transcript reflow, and streaming changes.

In addition, cache the **unselected canonical fullscreen frame**. On release, extract plain text from that frame with ANSI-aware cell slicing before applying selection styles. This avoids trying to recover text from an already inverted frame. Define and test newline, wrapped-line, trailing-space, and wide-character behavior explicitly.

### 3. Add an OSC 52 clipboard primitive at the terminal boundary

Add a TUI/terminal-layer operation such as:

```typescript
writeClipboardOsc52(text: string): boolean
```

Its wire format should be:

```typescript
const payload = Buffer.from(text, "utf8").toString("base64");
terminal.write(`\x1b]52;c;${payload}\x07`);
```

Use a bounded payload. Pi already caps encoded OSC 52 at 100,000 bytes; reusing that limit avoids unbounded terminal writes. Return failure when the selection exceeds the cap so the UI can report that copy did not occur.

Always emit the plain OSC form. A tmux DCS passthrough copy may be added as a secondary compatibility form after testing, but must not replace plain OSC: a Pi process inside Herdr can inherit `TMUX` from an outer tmux even though Herdr, not tmux, is Pi's immediate terminal parser.

Do not route this gesture solely through the native-first coding-agent `copyToClipboard()`. The TUI's OSC operation is an output protocol request to its immediate terminal/multiplexer, which is the correct nesting boundary.

### 4. Copy on completed release

On left release after a non-empty drag:

1. finalize endpoints;
2. extract text from the cached canonical viewport frame;
3. emit one logical clipboard request through OSC 52;
4. retain the visual highlight briefly or until the next click/key/scroll, matching Claude's visible feedback;
5. show a concise Pi toast/status such as `copied N chars to clipboard` only after successfully emitting a bounded request.

A click without motion must not copy. Scrollbar drags must never copy. Selection should be cleared before scrolling so coordinates cannot silently refer to different transcript text.

Expose a `fullscreenCopyOnSelect`/`copyOnSelect` boolean if users need persistent visual selection without copying; default it to `true` when fullscreen mouse is enabled. This mirrors both Claude's visible setting and Herdr's documented option without confusing their ownership.

### 5. Required tests

Add unit and PTY-level tests for:

- exact `ESC[<0;…M` press, `ESC[<32;…M` move, and `ESC[<0;…m` release;
- release emits `ESC]52;c;<base64>BEL` whose payload decodes to exactly the highlighted text;
- click-without-drag emits no OSC 52;
- reverse and multi-line drags;
- ANSI styles, hyperlinks, combining marks, emoji, and wide graphemes;
- transcript-only clamping and exclusion of dock/jump row/scrollbar/overlays;
- selection clearing on wheel, keyboard scroll, resize, reflow, and new streamed content;
- payload limit behavior;
- `copyOnSelect = false` retains selection and emits no clipboard write;
- mouse-disabled fullscreen emits no DECSET 1002/1006 and leaves input untouched;
- an executable PTY fixture equivalent to the Herdr probe, asserting that OSC 52 is visible at the pane boundary.

A Herdr-specific smoke test can remain black-box/optional, but the protocol contract should be covered without depending on Herdr in the normal test suite.

## Final answer

To retain fullscreen mouse scrolling and get Claude-like selection under Herdr, Pi must **own both gestures and explicitly request the copy**. The correct contract is:

```text
DECSET 1002 + 1006
→ Pi handles wheel and left drag
→ Pi paints/extracts transcript selection
→ Pi emits plain OSC 52 on release
→ Herdr forwards the clipboard write
```

Turning mouse reporting off delegates selection to mechanism (a), but sacrifices the requested fullscreen mouse behavior. Visual Pi selection without OSC 52 is also insufficient: Herdr's `copy_on_select` is intentionally bypassed whenever the pane app requests mouse reporting.

## Implementation outcome

After these experiments, the Pi worktree implemented the recommended path: fullscreen mouse capture defaults on, Pi extracts the viewport-local selection from its canonical frame, and a completed drag emits one bounded plain OSC 52 write. The implementation clears stale coordinate selections when the canonical frame changes and excludes the dock, jump row, visible or reserved scrollbar lane, overlays, and click-only gestures.
