# Changelog

All notable changes to Gitwright are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1]

- Resize the Author, Date and Hash columns by dragging their header edge; double-click resets a column.
- Works at any width: below 900px the details move under the commit list, and docked in the side bar the branches pane hides and the filters share rows. Column headers no longer overlap.
- Branch and tag labels keep their full size; long commit messages are shortened instead.
- Clearer names for the toolbar and view buttons (for example *Fetch All Remotes*, *Push Current Branch*, *Switch Branch…*), and better screen reader support for the commit list.
- README with screenshots.

## [0.1.0]

First version.

- Git log in the bottom panel or an editor tab: commit graph, branch and tag labels, filters, branches pane with favorites, details pane, multi-selection.
- History editing: edit message, fixup or squash into the previous commit, fixup or squash local changes into any commit, squash or fix up any selection of commits, drop, interactive rebase editor.
- Drag and drop: drop onto a commit to fix it up (hold Alt/Option to squash), drop between commits to reorder.
- Undo after every history change, force push with lease for pushed branches, restore deleted branches and tags.
- Banner to continue, skip or abort a paused rebase, merge, cherry-pick or revert.
- Branch actions, commit actions, per-file actions, smart checkout.
- File history (follows renames), history for selected lines, blame annotations.
