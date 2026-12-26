<p align="center">
  <img src=".github/icon.svg" alt="" width="160" height="160">
</p>

<h1 align="center">Shatter Shell</h1>

<p align="center">
  <a href="https://github.com/adil192/shatter-shell/releases/latest"><img src="https://img.shields.io/github/v/release/adil192/shatter-shell" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/adil192/shatter-shell" alt="License"></a>
</p>

Shatter Shell brings i3-like tiling to GNOME Shell. Windows arrange themselves as you open them, and you can move, resize and group them into tabs with the keyboard or the mouse. It's still the GNOME desktop you know, and you can turn tiling off at any time. It's a maintained fork of [pop-os/shell](https://github.com/pop-os/shell).

[![Windows tile, move, resize and turn into tabs](demo/videos/overview.webp)](demo/videos/overview.mp4)

[Install](#install) · [First steps](#first-steps) · [Features](#features) · [Settings](#settings) · [Troubleshooting](#troubleshooting) · [Developing](#developing)

## Features

### Tiling

New windows share the screen with the ones that are already open. When you close one, the others fill the gap.

[![Windows share the screen as they open and close](demo/videos/tiling.webp)](demo/videos/tiling.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>O</kbd> | Switch a split between side by side and stacked vertically |
| <kbd>Super</kbd> <kbd>Q</kbd> | Close the window |
| <kbd>Super</kbd> <kbd>M</kbd> | Maximize the window, or put it back |

### Moving focus

Go to the window in any direction. An optional active hint outlines the focused window.

[![The focus moves with the arrow keys](demo/videos/focus.webp)](demo/videos/focus.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Focus the window in that direction |

### Moving windows

Drag a window over another one, and a preview shows where it will land. With the keyboard, enter adjustment mode first.

[![Windows move with the mouse and the keyboard](demo/videos/moving.webp)](demo/videos/moving.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>Enter</kbd> | Enter adjustment mode |
| <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Move the window |
| <kbd>Ctrl</kbd> <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Swap it with another window |
| <kbd>Enter</kbd> / <kbd>Esc</kbd> | Apply or cancel |

### Resizing

Drag any edge of a window, and its neighbors adjust. You can do the same in adjustment mode.

[![Windows resize together with their neighbors](demo/videos/resizing.webp)](demo/videos/resizing.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>Enter</kbd> | Enter adjustment mode |
| <kbd>Shift</kbd> <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Resize the window |
| <kbd>Enter</kbd> / <kbd>Esc</kbd> | Apply or cancel |

### Tabs

Group windows into tabs that share one tile, whichever apps they belong to. Windows you open from a group become tabs, and you can drop others in the middle of it to add them.

[![Windows are grouped into tabs](demo/videos/tabs.webp)](demo/videos/tabs.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>S</kbd> | Turn tabs on or off for the window |
| <kbd>Super</kbd> <kbd>←</kbd> / <kbd>→</kbd> | Switch tabs |

### Floating windows

Take a window out of the layout, or turn tiling off altogether. For apps that should never tile, add an exception under "Floating window exceptions" in the panel menu.

[![A window floats above the tiled ones](demo/videos/floating.webp)](demo/videos/floating.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>G</kbd> | Float the window, or tile it again |
| <kbd>Super</kbd> <kbd>Y</kbd> | Turn tiling on or off for all windows |

### Multitasking

Every monitor and every workspace has its own layout. Drag a window to another monitor or take it to another workspace, and it tiles there.

[![Windows move between monitors and workspaces](demo/videos/multitasking.webp)](demo/videos/multitasking.mp4)

| Shortcut | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Move the focus, also to other monitors |
| <kbd>Super</kbd> <kbd>Shift</kbd> <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> | Send the window to the monitor in that direction |
| <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>←</kbd><kbd>→</kbd> | Switch workspaces |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Alt</kbd> <kbd>←</kbd><kbd>→</kbd> | Take the window to another workspace |

If only your main monitor switches workspaces, choose "Workspaces on all displays" in GNOME Settings under Multitasking.

For all shortcuts, open the Shatter Shell menu in the top bar and click "View all...".

## Settings

The Shatter Shell menu in the top bar has the settings you'll change most. "More settings" has the rest. Tabs are called "stacks" there.

| Setting | What it does |
| --- | --- |
| Tile windows | Turns tiling on or off |
| Show active hint | Outlines the focused window, in a color of your choice |
| Gaps | Sets the space between windows and around them |
| Smart gaps | Removes the outer gap when there's only one window |
| Animate window movements | Follows GNOME's reduced motion setting, unless you turn it on or off here |
| Allow stacking with mouse | Lets you drop a window onto another one to make tabs |
| Max window width | Keeps windows from getting too wide on large monitors |
| Mouse cursor follows active window | Moves the pointer along when you switch windows with the keyboard |
| Oversized windows | Sets how large a window's minimum size can be before it floats instead of tiling |

## Install

Shatter Shell works on GNOME 49 to 51. Expand the section that fits your system:

<details>
<summary><b>Install on <img src="https://raw.githubusercontent.com/PapirusDevelopmentTeam/papirus-icon-theme/refs/heads/master/Papirus/32x32/apps/distributor-logo-fedora.svg" width="16" height="16" aria-hidden="true"> Fedora and Fedora-based distros</b></summary>

Shatter Shell is included in the [Terra](https://terrapkg.com/) community repo.

1.  Add the Terra repo if you haven't already:
    ```bash
    sudo dnf install --nogpgcheck --repofrompath 'terra,https://repos.fyralabs.com/terra$releasever' terra-release
    ```
2.  Remove the original Pop Shell if you have it:
    ```bash
    sudo dnf remove gnome-shell-extension-pop-shell
    ```
3.  Install Shatter Shell:
    ```bash
    sudo dnf install gnome-shell-extension-shatter-shell
    ```
</details>
<details>
<summary><b>Install on <img src="https://github.com/PapirusDevelopmentTeam/papirus-icon-theme/raw/refs/heads/master/Papirus/32x32/apps/distributor-logo-archlinux.svg" width="16" height="16" aria-hidden="true"> Arch and Arch-based distros</b></summary>

This repo includes a PKGBUILD for Arch.

1.  Clone this repo:
    ```bash
    git clone https://github.com/adil192/shatter-shell
    cd shatter-shell
    ```
2.  Build and install:
    ```bash
    cd packaging/pkgbuild/
    makepkg -si
    ```
</details>
<details>
<summary><b>Install on any distro from a GitHub release</b></summary>

1.  Download the zip from [the latest release](https://github.com/adil192/shatter-shell/releases/latest).
2.  Run `gnome-extensions install -f path/to/shatter-shell@adilhanney.com_*.zip`.
</details>
<details>
<summary><b>Install on any distro from source</b></summary>

To get the latest bleeding edge changes, build Shatter Shell from source:

1.  Install build dependencies, e.g.:
    ```bash
    sudo dnf install make git npm gettext
    ```
2.  Clone this repo:
    ```bash
    git clone https://github.com/adil192/shatter-shell
    cd shatter-shell
    ```
3.  Build and install:
    ```bash
    make local-install
    ```

    **Note**: Make sure to use `make local-install` NOT `make install`.
    The latter is intended for package maintainers and bypasses the GNOME extension installation process.
    Run `make help` to see an outline of all targets.
</details>
<br>

## First steps

1.  Log out and back in, so that GNOME finds the extension.
2.  Enable it in [Extension Manager](https://flathub.org/en/apps/com.mattjakeman.ExtensionManager), or run `gnome-extensions enable shatter-shell@adilhanney.com` in a terminal.
3.  If a welcome window opens, let it set up the keyboard shortcuts. Some of GNOME's own shortcuts would get in the way otherwise.
4.  Press <kbd>Super</kbd> <kbd>Y</kbd> to turn tiling on. It's off at first.
5.  Open two windows, and they share the screen.

## Troubleshooting

**Windows don't tile.** Check that tiling is on with <kbd>Super</kbd> <kbd>Y</kbd>. If only one window doesn't tile, press <kbd>Super</kbd> <kbd>G</kbd> to force it. Windows float on their own if they can't be resized, need a lot of space, or are in the list of floating window exceptions.

**An app shouldn't tile.** Add it under "Floating window exceptions" in the Shatter Shell menu.

**A shortcut does nothing, or something else.** GNOME or another extension may use the same one. Look for it in GNOME Settings under Keyboard → View and Customize Shortcuts.

**The extension isn't listed after installing it.** Log out and back in.

For anything else, [open an issue](https://github.com/adil192/shatter-shell/issues).

## Coming from Pop Shell

Shatter Shell is a fork of [pop-os/shell](https://github.com/pop-os/shell), which is no longer being developed<sup>[source](https://github.com/pop-os/shell/issues/1829#issuecomment-5511896163)</sup>. The main differences:

- It supports new GNOME versions, up to GNOME 51.
- Windows move smoothly when the layout changes.
- Tabs are easier to click, and the tabs, settings and dialogs match GNOME's look.
- Windows that don't tile well, such as those with a fixed or very large size, float on their own.
- It overrides fewer of GNOME's shortcuts. The vim-style <kbd>H</kbd> <kbd>J</kbd> <kbd>K</kbd> <kbd>L</kbd> ones are gone.
- The launcher (<kbd>Super</kbd> <kbd>/</kbd>) is gone too. Use GNOME's overview instead.

The [releases](https://github.com/adil192/shatter-shell/releases) list everything that has changed.

## Uninstall

1.  Remove the extension with [Extension Manager](https://flathub.org/en/apps/com.mattjakeman.ExtensionManager), or run `gnome-extensions uninstall shatter-shell@adilhanney.com` in a terminal. If you installed a package, remove it with your package manager instead.
2.  Get GNOME's shortcuts back. Open the "Keyboard Shortcuts" page in GNOME Settings and click "Reset All...".

> [!WARNING]
> "Reset All..." also resets the shortcuts you've changed yourself. To keep them, only reset the ones that Shatter Shell changes:

<details>
<summary>Reset only Shatter Shell's changes</summary>

```bash
gsettings reset org.gnome.desktop.wm.keybindings close
gsettings reset org.gnome.desktop.wm.keybindings maximize
gsettings reset org.gnome.desktop.wm.keybindings unmaximize
gsettings reset org.gnome.desktop.wm.keybindings toggle-maximized
gsettings reset org.gnome.mutter.keybindings toggle-tiled-left
gsettings reset org.gnome.mutter.keybindings toggle-tiled-right
gsettings reset org.gnome.mutter.wayland.keybindings restore-shortcuts
gsettings reset org.gnome.settings-daemon.plugins.media-keys screensaver
gsettings reset org.gnome.settings-daemon.plugins.media-keys rotate-video-lock-static
gsettings reset org.gnome.shell.keybindings toggle-message-tray
gsettings reset org.gnome.shell.keybindings toggle-quick-settings
```
</details>

## Developing

Please install the following as dependencies when developing:

- `make`
- [`Node.js`](https://nodejs.org/en/) (22.18 or newer)
- `gettext`
- [`dart-sass`](https://sass-lang.com/install/) (optional, for faster builds)
- `mutter-devkit` (optional, for testing)

To test your changes while working on the shell, run `make debug` to start a nested GNOME session. `make test` runs the tests, and [TESTING.md](TESTING.md) lists what to check by hand.
See the documentation at https://gjs.guide/extensions/development/debugging.html.

## License

Licensed under the GNU General Public License, Version 3.0, ([LICENSE](LICENSE) or https://www.gnu.org/licenses/gpl-3.0.en.html)

### Contribution

Any contribution intentionally submitted for inclusion in the work by you shall be licensed under the GNU GPLv3.
