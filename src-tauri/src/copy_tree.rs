//! Copying a file or a folder to another drive, and proving that the copy is
//! whole. For Recently deleted (`deleted.rs`, #174): what a rename cannot move
//! is copied, compared, and only then removed.
//!
//! Links are copied as links and never followed, neither when copying nor when
//! comparing: what they lead to is not part of the item.

use crate::commands::files::is_skipped_name;
use crate::sync::files::only_in_icloud;
use std::fs;
use std::io::{Error, ErrorKind, Read, Result};
use std::path::Path;

/// How many bytes the file or folder at `path` holds, hidden files included.
/// Stops counting beyond `limit`.
pub fn bytes_up_to(path: &Path, limit: u64) -> Result<u64> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() {
        return Ok(meta.len());
    }
    let mut bytes = 0;
    for entry in fs::read_dir(path)? {
        bytes += bytes_up_to(&entry?.path(), limit)?;
        if bytes > limit {
            break;
        }
    }
    Ok(bytes)
}

/// The files in the folder `dir` that doc-md shows, as `/`-separated paths
/// below it. Sync goes by the same rule for what is hidden (`files::scan`).
pub fn shown_files(dir: &Path) -> Vec<String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if is_skipped_name(&name) {
                continue;
            }
            let path = format!("{prefix}{name}");
            match fs::symlink_metadata(entry.path()) {
                Ok(meta) if meta.is_dir() => walk(&entry.path(), &format!("{path}/"), out),
                _ => out.push(path),
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, "", &mut out);
    out
}

/// True if there is a file in the folder `dir` that `shown_files` leaves out,
/// so that nobody takes the folder for an empty one. Not for what the system
/// itself puts into folders.
pub fn has_hidden_files(dir: &Path) -> bool {
    fn walk(dir: &Path, hidden: bool) -> bool {
        fs::read_dir(dir).into_iter().flatten().flatten().any(|entry| {
            let path = entry.path();
            let name = entry.file_name();
            // One that cannot be written as text is not shown either
            let hidden = hidden || name.to_str().is_none_or(is_skipped_name);
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_dir() => walk(&path, hidden),
                _ => hidden && name != ".DS_Store" && !is_companion(&path),
            }
        })
    }
    walk(dir, false)
}

/// True if part of the folder `dir` is only in iCloud (`files::only_in_icloud`):
/// what is here is a stand-in, and moved out of iCloud Drive it leads nowhere.
pub fn is_partly_in_icloud(dir: &Path) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|entry| {
        let is_dir = fs::symlink_metadata(entry.path()).is_ok_and(|meta| meta.is_dir());
        entry.file_name().to_str().and_then(only_in_icloud).is_some() || (is_dir && is_partly_in_icloud(&entry.path()))
    })
}

/// True for `._Plan.md` beside `Plan.md`: on a volume that has no room for
/// them (most USB sticks), macOS keeps a file's Finder tags and the like in
/// such a second file. It makes, copies, moves and removes it by itself,
/// together with the real one, so we would only get in its way. Known by its
/// first bytes: a file that only has such a name is a file like any other.
pub fn is_companion(path: &Path) -> bool {
    let of = path.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_prefix("._"));
    let Some(of) = of.filter(|_| cfg!(target_os = "macos")) else { return false };
    let mut start = [0; 4];
    let read = fs::File::open(path).and_then(|mut file| file.read_exact(&mut start));
    read.is_ok() && start == [0x00, 0x05, 0x16, 0x07] && fs::symlink_metadata(path.with_file_name(of)).is_ok()
}

/// Make a folder that only its owner may look into.
pub fn new_private_folder(path: &Path) -> Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(path);
    // Windows knows no such mode: a new folder takes over the rights of the one it is in
    #[cfg(not(unix))]
    fs::create_dir(path)
}

/// Copy the file, folder or link at `from` to `to`, where nothing may be yet.
/// `to` has to be in a `new_private_folder`: until a copy is finished, others
/// may be able to read it who may not read the original.
///
/// Date, permissions, Finder tags and the mark of a file that came from the
/// internet go with it, where the volume has them. What cannot be copied (a
/// socket, a file nobody may read) is an error, and the copy is not whole.
pub fn copy(from: &Path, to: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if is_locked(&meta) {
        // Its copy would be, too, and nothing could remove that again
        return Err(Error::new(ErrorKind::PermissionDenied, "it is locked"));
    }
    if meta.file_type().is_symlink() {
        return copy_link(from, to);
    }
    if meta.is_dir() {
        new_private_folder(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            if !is_companion(&entry.path()) {
                copy(&entry.path(), &to.join(entry.file_name()))?;
            }
        }
        share_as(to, &meta);
        return Ok(());
    }
    if !meta.is_file() {
        return Err(Error::new(ErrorKind::Unsupported, "neither a file nor a folder"));
    }
    if fs::symlink_metadata(to).is_ok() {
        return Err(ErrorKind::AlreadyExists.into());
    }
    // By the system, which knows what else belongs to a file
    fs::copy(from, to)?;
    // On the disk before the original goes. A read-only copy cannot be opened
    // for writing, and then not every system can be asked
    let copied = fs::OpenOptions::new().write(true).open(to);
    if let Ok(copied) = &copied {
        copied.sync_all()?;
    }
    // Some volumes keep no such date. That is no reason to keep no copy
    let _ = copied.or_else(|_| fs::File::open(to)).and_then(|copied| copied.set_modified(meta.modified()?));
    Ok(())
}

/// "Locked" in the Finder: may not be changed, moved or removed.
#[cfg(target_os = "macos")]
fn is_locked(meta: &fs::Metadata) -> bool {
    const IMMUTABLE_BY_OWNER_OR_SYSTEM: u32 = 0x0000_0002 | 0x0002_0000;
    std::os::macos::fs::MetadataExt::st_flags(meta) & IMMUTABLE_BY_OWNER_OR_SYSTEM != 0
}

#[cfg(not(target_os = "macos"))]
fn is_locked(_meta: &fs::Metadata) -> bool {
    false
}

/// Now that the copy is finished: whoever could look into the original folder
/// may look into this one. Its owner always may, and may change it: a copy
/// that is read-only could not be removed again.
#[cfg(unix)]
fn share_as(to: &Path, meta: &fs::Metadata) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(to, fs::Permissions::from_mode(meta.permissions().mode() | 0o700));
}

/// On Windows it takes this from the folder it is in, as any new one does.
#[cfg(not(unix))]
fn share_as(_to: &Path, _meta: &fs::Metadata) {}

/// Not every volume holds links, and on Windows making one needs a special
/// right. That is `Unsupported`, whatever the system calls it: it does not
/// change by trying again.
fn copy_link(from: &Path, to: &Path) -> Result<()> {
    let target = fs::read_link(from)?;
    make_link(from, &target, to)
        .map_err(|e| Error::new(ErrorKind::Unsupported, format!("a link cannot be made there: {e}")))
}

#[cfg(unix)]
fn make_link(_from: &Path, target: &Path, to: &Path) -> Result<()> {
    std::os::unix::fs::symlink(target, to)
}

/// Windows has two kinds of links. `from`: the one that is copied.
#[cfg(windows)]
fn make_link(from: &Path, target: &Path, to: &Path) -> Result<()> {
    use std::os::windows::fs::{symlink_dir, symlink_file, FileTypeExt};
    if fs::symlink_metadata(from)?.file_type().is_symlink_dir() {
        symlink_dir(target, to)
    } else {
        symlink_file(target, to)
    }
}

/// `fs::remove_dir_all`, for a folder that is to go whatever is in it. If that
/// does not work at first, what protects things from their own owner is taken
/// off, and it is tried once more (`make_removable`).
///
/// Also where macOS keeps companions (`is_companion`): it removes them together
/// with their files, and `remove_dir_all` gives up halfway when something from
/// its list is gone. So they go first.
pub fn remove_folder(dir: &Path) -> Result<()> {
    fn remove_companions(dir: &Path) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir()) {
                remove_companions(&path);
            } else if is_companion(&path) {
                let _ = fs::remove_file(&path);
            }
        }
    }
    let is_dir = fs::symlink_metadata(dir)?.is_dir();
    let remove = || {
        if cfg!(target_os = "macos") && is_dir {
            remove_companions(dir);
        }
        fs::remove_dir_all(dir)
    };
    remove().or_else(|_| {
        make_removable(dir);
        remove()
    })
}

/// Take off what keeps an owner from removing this, and all that is in it: a
/// folder that is read-only, on Windows also a file, and "Locked" on a Mac.
/// What does not work shows when it is removed. Links stay as they are: this
/// would change what they lead to.
fn make_removable(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else { return };
    if meta.file_type().is_symlink() {
        return;
    }
    #[cfg(target_os = "macos")]
    unlock(path, &meta);
    #[cfg(windows)]
    if meta.permissions().readonly() {
        let mut open = meta.permissions();
        open.set_readonly(false);
        let _ = fs::set_permissions(path, open);
    }
    if meta.is_dir() {
        // Gives its owner every right to a folder
        share_as(path, &meta);
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            make_removable(&entry.path());
        }
    }
}

/// Take off "Locked" (`is_locked`), where its owner may.
#[cfg(target_os = "macos")]
fn unlock(path: &Path, meta: &fs::Metadata) {
    use std::os::unix::ffi::OsStrExt;
    let flags = std::os::macos::fs::MetadataExt::st_flags(meta);
    let open = flags & !(libc::UF_IMMUTABLE | libc::UF_APPEND);
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return };
    if open != flags {
        // SAFETY: `path` ends with a NUL and lives until after the call, which
        // only reads it
        unsafe { libc::chflags(path.as_ptr(), open) };
    }
}

/// True if everything at `original` is at `copy` as well, byte for byte. The
/// copy may hold more: then something was taken away from the original since,
/// for example by a removal that was cut short. Whatever cannot be looked at
/// makes this false.
pub fn is_covered(original: &Path, copy: &Path) -> bool {
    let covered = || -> Result<bool> {
        let (a, b) = (fs::symlink_metadata(original)?, fs::symlink_metadata(copy)?);
        if a.file_type().is_symlink() || b.file_type().is_symlink() {
            let links = a.file_type().is_symlink() && b.file_type().is_symlink();
            return Ok(links && fs::read_link(original)? == fs::read_link(copy)?);
        }
        if a.is_dir() && b.is_dir() {
            for entry in fs::read_dir(original)? {
                let entry = entry?;
                if !is_companion(&entry.path()) && !is_covered(&entry.path(), &copy.join(entry.file_name())) {
                    return Ok(false);
                }
            }
            return Ok(true);
        }
        Ok(a.is_file() && b.is_file() && a.len() == b.len() && same_bytes(original, copy)?)
    };
    covered().unwrap_or(false)
}

fn same_bytes(a: &Path, b: &Path) -> Result<bool> {
    let (mut a, mut b) = (fs::File::open(a)?, fs::File::open(b)?);
    let (mut left, mut right) = (vec![0; 64 * 1024], vec![0; 64 * 1024]);
    loop {
        let n = a.read(&mut left)?;
        if n == 0 {
            return Ok(b.read(&mut right)? == 0);
        }
        // Shorter by now: an error, and so not the same
        b.read_exact(&mut right[..n])?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, UNIX_EPOCH};

    fn dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("docmd-copy-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("Work/notes/empty")).unwrap();
        fs::write(dir.join("Work/Plan.md"), "plan").unwrap();
        fs::write(dir.join("Work/notes/Übung.md"), "x".repeat(200_000)).unwrap();
        fs::write(dir.join("Work/.hidden"), "h").unwrap();
        dir
    }

    #[test]
    fn a_folder_is_copied_with_everything_in_it() {
        let dir = dir("folder");
        let when = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(dir.join("Work/Plan.md")).unwrap().set_modified(when).unwrap();
        copy(&dir.join("Work"), &dir.join("Copy")).unwrap();
        assert!(is_covered(&dir.join("Work"), &dir.join("Copy")) && is_covered(&dir.join("Copy"), &dir.join("Work")));
        assert!(dir.join("Copy/notes/empty").is_dir());
        assert_eq!(fs::read_to_string(dir.join("Copy/.hidden")).unwrap(), "h");
        assert_eq!(fs::metadata(dir.join("Copy/Plan.md")).unwrap().modified().unwrap(), when);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_is_copied_over_what_is_there() {
        let dir = dir("taken");
        fs::write(dir.join("Taken.md"), "mine").unwrap();
        assert!(copy(&dir.join("Work/Plan.md"), &dir.join("Taken.md")).is_err());
        assert!(copy(&dir.join("Work"), &dir.join("Taken.md")).is_err());
        assert_eq!(fs::read_to_string(dir.join("Taken.md")).unwrap(), "mine");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_copy_that_lacks_anything_or_differs_does_not_cover_the_original() {
        let dir = dir("covered");
        let (work, copied) = (dir.join("Work"), dir.join("Copy"));
        let spoil: [(&str, fn(&Path)); 6] = [
            ("a file is missing", |c| fs::remove_file(c.join("notes/Übung.md")).unwrap()),
            ("a hidden file is missing", |c| fs::remove_file(c.join(".hidden")).unwrap()),
            ("an empty folder is missing", |c| fs::remove_dir(c.join("notes/empty")).unwrap()),
            ("the last byte differs", |c| fs::write(c.join("notes/Übung.md"), format!("{}y", "x".repeat(199_999))).unwrap()),
            ("a file is shorter", |c| fs::write(c.join("Plan.md"), "pla").unwrap()),
            ("a folder is a file", |c| {
                fs::remove_dir(c.join("notes/empty")).unwrap();
                fs::write(c.join("notes/empty"), "").unwrap();
            }),
        ];
        for (what, spoil) in spoil {
            copy(&work, &copied).unwrap();
            assert!(is_covered(&work, &copied));
            spoil(&copied);
            assert!(!is_covered(&work, &copied), "{what}");
            fs::remove_dir_all(&copied).unwrap();
        }
        // More in the copy than in the original is fine: a removal was cut short
        copy(&work, &copied).unwrap();
        fs::remove_file(work.join("Plan.md")).unwrap();
        assert!(is_covered(&work, &copied));
        assert!(!is_covered(&work, &dir.join("nothing")));
        assert!(!is_covered(&dir.join("nothing"), &copied));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_copied_as_links_and_never_followed() {
        use std::os::unix::fs::symlink;
        let dir = dir("links");
        fs::create_dir(dir.join("outside")).unwrap();
        fs::write(dir.join("outside/secret.md"), "x".repeat(5000)).unwrap();
        symlink(dir.join("outside"), dir.join("Work/door")).unwrap();
        symlink("nowhere", dir.join("Work/dead")).unwrap();
        copy(&dir.join("Work"), &dir.join("Copy")).unwrap();
        assert_eq!(fs::read_link(dir.join("Copy/door")).unwrap(), dir.join("outside"));
        assert_eq!(fs::read_link(dir.join("Copy/dead")).unwrap(), Path::new("nowhere"));
        assert!(is_covered(&dir.join("Work"), &dir.join("Copy")));
        let taken = copy(&dir.join("Work/dead"), &dir.join("Copy/dead")).unwrap_err();
        assert_eq!(taken.kind(), ErrorKind::Unsupported, "{taken}");
        // A folder with the same things in it is not the link
        fs::remove_file(dir.join("Copy/door")).unwrap();
        copy(&dir.join("outside"), &dir.join("Copy/door")).unwrap();
        assert!(!is_covered(&dir.join("Work"), &dir.join("Copy")));
        assert!(bytes_up_to(&dir.join("Work"), u64::MAX).unwrap() < 205_000, "what a link leads to does not count");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn what_macos_keeps_beside_a_file_is_not_copied_but_a_file_with_such_a_name_is() {
        let dir = dir("companion");
        let (work, copied) = (dir.join("Work"), dir.join("Copy"));
        fs::write(work.join("._Plan.md"), [0x00, 0x05, 0x16, 0x07, 0x00, 0x02]).unwrap();
        copy(&work, &copied).unwrap();
        assert!(!copied.join("._Plan.md").exists() && is_covered(&work, &copied));
        fs::remove_dir_all(&copied).unwrap();
        // Text in it, or nothing it could belong to: somebody's own file
        fs::write(work.join("._Plan.md"), "text").unwrap();
        fs::write(work.join("._Alone.md"), [0x00, 0x05, 0x16, 0x07]).unwrap();
        copy(&work, &copied).unwrap();
        assert!(copied.join("._Plan.md").exists() && copied.join("._Alone.md").exists());
        fs::remove_file(copied.join("._Alone.md")).unwrap();
        assert!(!is_covered(&work, &copied));
        remove_folder(&work).unwrap();
        assert!(!work.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_stays_private_and_can_be_removed_again() {
        use std::os::unix::fs::PermissionsExt;
        let dir = dir("private");
        let mode = |path: PathBuf| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        fs::set_permissions(dir.join("Work/Plan.md"), fs::Permissions::from_mode(0o600)).unwrap();
        fs::set_permissions(dir.join("Work/notes"), fs::Permissions::from_mode(0o500)).unwrap();
        copy(&dir.join("Work"), &dir.join("Copy")).unwrap();
        assert_eq!((mode(dir.join("Copy/Plan.md")), mode(dir.join("Copy/notes"))), (0o600, 0o700));
        fs::remove_dir_all(dir.join("Copy")).unwrap();
        new_private_folder(&dir.join("Mine")).unwrap();
        assert_eq!(mode(dir.join("Mine")), 0o700);
        // A read-only file keeps its date as well
        let when = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::File::open(dir.join("Work/Plan.md")).unwrap().set_modified(when).unwrap();
        fs::set_permissions(dir.join("Work/Plan.md"), fs::Permissions::from_mode(0o400)).unwrap();
        copy(&dir.join("Work/Plan.md"), &dir.join("Mine/Plan.md")).unwrap();
        assert_eq!(fs::metadata(dir.join("Mine/Plan.md")).unwrap().modified().unwrap(), when);
        fs::set_permissions(dir.join("Work/notes"), fs::Permissions::from_mode(0o700)).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_file_from_the_internet_stays_marked_and_a_locked_one_is_not_copied() {
        let dir = dir("marked");
        let run = |tool: &str, args: &[&str], path: &Path| {
            let output = std::process::Command::new(tool).args(args).arg(path).output().unwrap();
            assert!(output.status.success(), "{tool}: {output:?}");
            String::from_utf8(output.stdout).unwrap()
        };
        let mark = "0081;00000000;Test;";
        run("/usr/bin/xattr", &["-w", "com.apple.quarantine", mark], &dir.join("Work/Plan.md"));
        copy(&dir.join("Work"), &dir.join("Copy")).unwrap();
        assert!(run("/usr/bin/xattr", &["-p", "com.apple.quarantine"], &dir.join("Copy/Plan.md")).starts_with(mark));
        run("/usr/bin/chflags", &["uchg"], &dir.join("Work/Plan.md"));
        let refused = copy(&dir.join("Work"), &dir.join("Second"));
        run("/usr/bin/chflags", &["nouchg"], &dir.join("Work/Plan.md"));
        assert!(refused.unwrap_err().to_string().contains("locked"));
        fs::remove_dir_all(dir.join("Second")).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn size_and_files() {
        let dir = dir("size");
        assert_eq!(bytes_up_to(&dir.join("Work"), u64::MAX).unwrap(), 200_005);
        assert!(bytes_up_to(&dir.join("Work"), 10).unwrap() > 10);
        assert_eq!(bytes_up_to(&dir.join("Work/Plan.md"), 1).unwrap(), 4);
        fs::create_dir(dir.join("Work/node_modules")).unwrap();
        fs::write(dir.join("Work/node_modules/x.js"), "x").unwrap();
        let mut shown = shown_files(&dir.join("Work"));
        shown.sort();
        assert_eq!(shown, ["Plan.md", "notes/Übung.md"]);
        let _ = fs::remove_dir_all(&dir);
    }
}
