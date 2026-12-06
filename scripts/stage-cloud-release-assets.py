"""Verify CI acceptance and stage the corresponding release files."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha256(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verify_assets(directory, manifest, files):
    digests = {}
    for line in (directory / manifest).read_text(encoding='utf-8-sig').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64}) [ *](?:dist/)?([^/\\]+)', line)
        require(match, f'Invalid entry in {manifest}')
        digest, name = match.groups()
        require(name not in digests, f'Duplicate entry in {manifest}: {name}')
        digests[name] = digest
    for file in files:
        require(file.is_file() and not file.is_symlink(), f'Missing release asset: {file}')
        require(file.name in digests, f'Unlisted release asset: {file}')
        require(sha256(file) == digests[file.name], f'SHA256 mismatch: {file}')


def media_source(directory, pattern):
    files = list(directory.glob(pattern))
    require(len(files) == 1, f'Expected one media source archive for {directory / pattern}')
    return files[0]


def verify_receipt(file, source, version):
    receipt = json.loads(file.read_text(encoding='utf-8'))
    require(receipt.get('passed') is True and receipt.get('sourceCommit') == source
            and receipt.get('version') == version, f'Invalid acceptance receipt: {file}')
    return receipt


def main():
    source = os.environ['SOURCE_SHA']
    version = os.environ['VERSION']
    require(re.fullmatch(r'\d+\.\d+', version) and os.environ['RELEASE_TAG'] == f'v{version}',
            'Release tag must match the two-part version')
    source_directory = Path(os.environ.get('SOURCE_DIRECTORY', '.'))
    require(subprocess.check_output(['git', '-C', source_directory, 'rev-parse', 'HEAD'], text=True).strip() == source,
            'Checked-out source SHA mismatch')
    package_version = json.loads((source_directory / 'package.json').read_text(encoding='utf-8'))['version']
    require(package_version == f'{version}.0', 'Package and release versions differ')

    cloud = Path('cloud')
    windows, linux, macos = (cloud / platform for platform in ('windows', 'linux', 'macos'))
    include_linux = bool(os.environ.get('LINUX_RUN_ID'))
    include_macos = bool(os.environ.get('MACOS_RUN_ID'))
    directories = [windows] + ([linux] if include_linux else []) + ([macos] if include_macos else [])
    for directory in directories:
        require((directory / 'SOURCE-SHA.txt').read_text(encoding='utf-8-sig').strip() == source,
                f'Source SHA mismatch: {directory}')

    playback = verify_receipt(cloud / 'windows-verification/result.json', source, package_version)
    require(playback.get('playbackTested') is True and playback.get('appDownloadQueue', {}).get('tested') is True,
            'Windows candidate requires real App downloads and playback')
    verify_receipt(cloud / 'windows-verification/installer-result.json', source, package_version)

    prefix = f'hongguo-downloader-{version}'
    tools = ('ffmpeg', 'librempeg')
    windows_files = [windows / name for name in (
        f'{prefix}-win-x64.exe', f'{prefix}-win-x64.zip', f'{prefix}-win-x64-setup.exe',
        f'{prefix}-win-x64-setup.exe.blockmap', f'{prefix}-windows-source.zip', 'latest.yml',
    )] + [media_source(windows, f'{tool}-*-win-x64-corresponding-source.tar.gz') for tool in tools]
    verify_assets(windows, 'WINDOWS-SHA256SUMS.txt', windows_files)
    files = windows_files

    if include_linux:
        linux_playback = verify_receipt(linux / 'linux-verification/appimage-result.json', source, package_version)
        require(len(linux_playback.get('realPlayback', {}).get('states', [])) == 2,
                'Linux candidate requires playback of both episodes')
        linux_files = [linux / f'{prefix}-linux-x64.AppImage'] + [
            media_source(linux, f'{tool}-*-linux-x64-corresponding-source.tar.gz') for tool in tools
        ]
        verify_assets(linux, 'LINUX-SHA256SUMS.txt', linux_files)
        files.extend(linux_files)

    if include_macos:
        for arch in ('arm64', 'x64'):
            macos_files = [macos / f'Hongguo-{version}-mac-{arch}.dmg', macos / f'{prefix}-mac-{arch}.zip']
            macos_files += [media_source(macos, f'{tool}-*-{arch}-corresponding-source.tar.gz') for tool in tools]
            verify_assets(macos, f'MACOS-{arch}-SHA256SUMS.txt', macos_files)
            files.extend(macos_files)
        macos_update = macos / 'latest-mac.yml'
        verify_assets(macos, 'MACOS-UPDATE-SHA256SUMS.txt', [macos_update])
        files.append(macos_update)

    publish = cloud / 'publish'
    publish.mkdir(exist_ok=True)
    require(not any(publish.iterdir()), 'Release staging directory must be empty')
    for file in files:
        shutil.copyfile(file, publish / file.name)
    archive = publish / f'hongguo-drama-{version}-source.zip'
    subprocess.run(['git', '-C', source_directory, 'archive', '--format=zip', f'--output={archive.resolve()}', source], check=True)
    if include_linux and include_macos:
        manifest = ''.join(f'{sha256(file)}  {file.name}\n' for file in sorted(publish.iterdir()))
        (publish / 'SHA256SUMS.txt').write_text(manifest, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
