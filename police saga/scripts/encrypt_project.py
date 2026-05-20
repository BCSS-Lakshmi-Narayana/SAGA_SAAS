
import os
import sys
import json
import hashlib
import tarfile
import shutil
from pathlib import Path
from datetime import datetime, timezone

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    print("[-] Error: 'cryptography' package not installed. (Run: pip install cryptography)")
    sys.exit(1)

# Paths
REPO_ROOT = Path(__file__).parent.parent
BUILD_ROOT = REPO_ROOT / "dist" / "vault_package"

def derive_key(hardware_id: str) -> bytes:
    return hashlib.sha256(hardware_id.encode()).digest()

def encrypt_file(file_path: Path, output_path: Path, key: bytes):
    aesgcm = AESGCM(key)
    nonce = os.urandom(12)
    file_size = file_path.stat().st_size

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, 'wb') as out_f:
        out_f.write(nonce)
        out_f.write(b'\x00' * 4)
        out_f.write(file_size.to_bytes(8, 'big'))
        with open(file_path, 'rb') as in_f:
            data = in_f.read()
            encrypted = aesgcm.encrypt(nonce, data, None)
            out_f.write(len(encrypted).to_bytes(4, 'big'))
            out_f.write(encrypted)

def create_tarball(source_dir: Path, output_filename: Path):
    with tarfile.open(output_filename, "w:gz") as tar:
        tar.add(source_dir, arcname=os.path.basename(source_dir), filter=lambda tarinfo: None if "node_modules" in tarinfo.name or "__pycache__" in tarinfo.name or ".git" in tarinfo.name or "venv" in tarinfo.name else tarinfo)

def build_secure_package(hardware_id: str):
    print(f"=" * 50)
    print("  VaultDeploy Encryption - BLURASAGA")
    print(f"=" * 50)
    
    key = derive_key(hardware_id)
    BUILD_ROOT.mkdir(parents=True, exist_ok=True)

    # 1. Package Backend
    backend_dir = REPO_ROOT / "backend"
    if backend_dir.exists():
        print("[*] Packaging Backend code (+ .env API Keys)...")
        tmp_tar = BUILD_ROOT / "backend.tar.gz"
        create_tarball(backend_dir, tmp_tar)
        encrypt_file(tmp_tar, BUILD_ROOT / "backend.tar.gz.enc", key)
        tmp_tar.unlink()
        print("[+] Backend encrypted -> backend.tar.gz.enc")

    # 2. Package Frontend
    frontend_dist = REPO_ROOT / "frontend" / "build"  # Ensure Next.js builds here
    if frontend_dist.exists():
        print("[*] Packaging Frontend static build...")
        tmp_tar = BUILD_ROOT / "frontend.tar.gz"
        create_tarball(frontend_dist, tmp_tar)
        encrypt_file(tmp_tar, BUILD_ROOT / "frontend.tar.gz.enc", key)
        tmp_tar.unlink()
        print("[+] Frontend encrypted -> frontend.tar.gz.enc")
    else:
        print("[!] Frontend 'out' folder not found. Please run 'npm run build' first!")

    # Generate License
    license_data = {
        "hardware_hash": hashlib.sha256(hardware_id.encode()).hexdigest().upper(),
        "issued_at": datetime.now(timezone.utc).isoformat(),
        "encrypted_packages": ["backend.tar.gz.enc", "frontend.tar.gz.enc"]
    }
    with open(BUILD_ROOT / "license.json", 'w') as f:
        json.dump(license_data, f, indent=2)
    print(f"\n[✓] Vault Ready! Output is in dist/vault_package/")

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python3 scripts/encrypt_project.py <HARDWARE_ID>")
        sys.exit(1)
    build_secure_package(sys.argv[1])

