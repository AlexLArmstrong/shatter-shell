# Shatter Shell

Shatter Shell is a keyboard-driven layer for GNOME Shell which allows for quick and sensible navigation and management of windows. The core feature of Shatter Shell is the addition of advanced tiling window management — a feature that has been highly sought within our community. For many — ourselves included — i3wm has become the leading competitor to the GNOME desktop.

Tiling window management in GNOME is virtually nonexistent, which makes the desktop awkward to interact with when your needs exceed that of two windows at a given time. Luckily, GNOME Shell is an extensible desktop with the foundations that make it possible to implement a tiling window manager on top of the desktop.

Therefore, we see an opportunity here to advance the usability of the GNOME desktop to better accommodate the needs of our community with Shatter Shell. Advanced tiling window management is a must for the desktop, so we've merged i3-like tiling window management with the GNOME desktop for the best of both worlds.

[![](./screenshot.webp)](https://raw.githubusercontent.com/adil192/shatter-shell/refs/heads/master_resolute/screenshot.webp)

## Fork notice

This is a fork of the original [pop-os/shell](https://github.com/pop-os/shell) repo,
which is no longer being developed<sup>[source](https://github.com/pop-os/shell/issues/1829#issuecomment-5511896163)</sup>.

Find a summary of this fork's main improvements in the [2.0.0 release](https://github.com/adil192/shatter-shell/releases/tag/2.0.0) and incremental improvements in the [other releases](https://github.com/adil192/shatter-shell/releases).

## Install

There are a few ways to install Shatter Shell. Expand the section that works for your system...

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

**Post-install (all methods)**:
After installing with one of the above methods, you need to log out and back in.
Then enable the extension in [Extension Manager](https://flathub.org/en/apps/com.mattjakeman.ExtensionManager).
Alternatively, run `gnome-extensions enable shatter-shell@adilhanney.com` in a terminal.

## Uninstall

Remove the extension with [Extension Manager](https://flathub.org/en/apps/com.mattjakeman.ExtensionManager). Alternatively, run `gnome-extensions uninstall shatter-shell@adilhanney.com` in a terminal.

Then open the "Keyboard Shortcuts" page in GNOME Settings and click the "Reset All..." button.

## Developing

Please install the following as dependencies when developing:

- `make`
- [`Node.js`](https://nodejs.org/en/) (22.18 or newer)
- `gettext`
- [`dart-sass`](https://sass-lang.com/install/) (optional, for faster builds)
- `mutter-devkit` (optional, for testing)
- `ffmpeg` (optional, to record failing e2e tests)
- Mutter's test library (optional, for e2e tests that plug in monitors):
  `mutter-devel` on Fedora, `libmutter-test-18` on Ubuntu 26.04

To test your changes while working on the shell, run `make debug` to start a nested GNOME session.
See the documentation at https://gjs.guide/extensions/development/debugging.html.

Run `make test` for the unit tests, and `make e2e` for the tests that run in a headless GNOME session.

End-to-end tests are in `tests/e2e/`. Each file runs in a shell of its own. It exports either one test,
`run(desktop)`, or several `cases` with names, which share the shell. After each case, its windows are closed and the
settings and monitors are restored. `make e2e CASE="part of a name"` only runs the cases with that in their name.

- `desktop` opens windows, switches workspaces and so on. It waits for the effect, so tests don't have to sleep.
- `desktop.settle()` waits until no timer or animation is pending and nothing changes any more. It also checks that the
  right windows are drawn: each has a color of its own, which has to fill most of its frame in a screenshot, and can't be
  anywhere else.
- `desktop.user` does things the way a user would. Tests whose names end in `.inputs.test.ts` run with the keyboard, the
  mouse and a touchscreen.
- Tests whose names end in `.hotplug.test.ts` start with the monitors in their `options`.
- `desktop.rotate(90)` turns the first monitor, as a tablet does when it's held upright.
- `desktop.expect_tiled(...windows)` checks that the windows fill their monitor and that the gaps between them are right.
- `desktop.expect_tile(window, x, y, width, height)` checks a window's place without having to think of the gaps.
- `desktop.configure({ 'active-hint': true })` changes settings until the end of the test.
- `desktop.open_app(name)` opens a small GTK app, for tests that need an app ID, a title or a minimum size.
- `known_bug('#95', async desktop => …)` skips a case until that bug is fixed, as `known_bug` in the `options` does for a
  file with one test. The fix removes the tag, which turns the test on. `make e2e KNOWN_BUGS=1` runs them all.
- `flaky('why', async desktop => …)` runs a case again if it fails, up to three times in total, and reports that. It's
  for tests that can't be made reliable. If the extension is what sometimes fails, that's a `known_bug`.

A file also fails if the extension logs an error while it runs. If the shell crashes or hangs, the other cases run in a
new one. The logs and recordings of failing tests are saved to `tests/e2e/results/`. A recording shows the keys,
the pointer and touches, and why the test failed.

As recording takes time, a test that fails runs a second time to be recorded. It counts as failed even if it passes then,
as that means there's a race. `make e2e RECORD=1` records all tests right away, to catch a race that is rare.

`make compare BEFORE=old.zip CASE="part of a name"` runs tests with an older build and the current one, and records both
side by side. That's useful to show what a pull request fixes.

`make fuzz` does random things until a window is hidden, drawn or tiled the wrong way, and then finds the fewest steps
that lead to that.

## License

Licensed under the GNU General Public License, Version 3.0, ([LICENSE](LICENSE) or https://www.gnu.org/licenses/gpl-3.0.en.html)

### Contribution

Any contribution intentionally submitted for inclusion in the work by you shall be licensed under the GNU GPLv3.
