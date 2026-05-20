
#!/bin/bash
set -e

echo "======================================"
echo "  Secure Entrypoint Started (BluraSaga)"
echo "======================================"

# Read the Hardware DNA
RAW_UUID=$(cat /sys/class/dmi/id/product_uuid 2>/dev/null || echo "MISSING")
if [ "$RAW_UUID" == "MISSING" ]; then
    echo "[!] Warning: Cannot read hardware UUID."
    RAW_UUID="FALLBACK_UUID"
fi

export RAW_UUID
echo "[*] Hardware Signature: ${RAW_UUID:0:13}..."

export SECURE_MEM="/dev/shm/app_vault"
mkdir -p "$SECURE_MEM"

echo "[*] Decrypting proprietary code and configurations into RAM..."
python3 - << 'EOF'
import sys, os, hashlib, struct, tarfile
try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    print("[FATAL] Python 'cryptography' package not found inside container!")
    sys.exit(1)

raw_uuid = os.environ.get('RAW_UUID', '')
if not raw_uuid:
    print("[FATAL] RAW_UUID environment variable is missing!")
    sys.exit(1)

key = hashlib.sha256(raw_uuid.encode()).digest()
aesgcm = AESGCM(key)
mem_dir = os.environ.get('SECURE_MEM')

def decrypt_tarball(enc_file, dec_file):
    if not os.path.exists(enc_file):
        print(f"[-] Missing: {enc_file}")
        return False
        
    try:
        with open(enc_file, 'rb') as f:
            nonce = f.read(12)
            f.read(4) # padding
            orig_size = struct.unpack('>Q', f.read(8))[0]
            f.read(4) # chunk size
            enc_data = f.read()
            dec_data = aesgcm.decrypt(nonce, enc_data, None)
            
        with open(dec_file, 'wb') as out_f:
            out_f.write(dec_data)
        
        with tarfile.open(dec_file, "r:gz") as tar:
            tar.extractall(path=mem_dir)
            
        os.remove(dec_file)
        return True
    except Exception as e:
        print(f"[FATAL] Decryption Failed for {enc_file} (Hardware Mismatch/Corrupt) - {e}")
        sys.exit(1)

success_backend = decrypt_tarball("/app/models_vault/backend.tar.gz.enc", f"{mem_dir}/backend.tar.gz")
success_frontend = decrypt_tarball("/app/models_vault/frontend.tar.gz.enc", f"{mem_dir}/frontend.tar.gz")

if success_backend or success_frontend:
    print("[+] Full project unlocked in secure memory.")
EOF

# Extract .env directly into the memory space
if [ -f "$SECURE_MEM/backend/.env" ]; then
    export $(grep -v '^#' $SECURE_MEM/backend/.env | xargs)
    rm -f $SECURE_MEM/backend/.env
    echo "[+] API Keys ingested into environment and wiped."
fi

echo "[*] Starting Nginx to serve secure frontend from RAM..."
nginx

if [ -d "$SECURE_MEM/backend" ]; then
    echo "[*] Booting FastAPI Pipeline natively from RAM..."
    cd "$SECURE_MEM/backend"
    uvicorn app.main:app --host 0.0.0.0 --port 8000
else
    echo "[FATAL] Backend missing. Exiting."
    exit 1
fi

