"""
Upload this whole folder to a Hugging Face Space (free hosting).

Before the first run:
    pip install huggingface_hub
    huggingface-cli login            # paste a token with "write" access from huggingface.co/settings/tokens
Then, from inside the cosmic-detector-app folder:
    python deploy_to_hf.py YOUR-USERNAME/cosmic-detector
"""
import json
import re
import sys
from pathlib import Path
from huggingface_hub import HfApi, create_repo

if len(sys.argv) != 2 or "/" not in sys.argv[1]:
    sys.exit("Usage: python deploy_to_hf.py YOUR-USERNAME/cosmic-detector")
repo = sys.argv[1]

# use the same Python version as Colab, so the pinned library versions install and the models load
meta = Path("backend/models/meta.json")
if not meta.exists():
    sys.exit("backend/models/meta.json is missing: unzip app_export.zip (notebook Step 31) into backend/models/ first.")
py = ".".join(json.load(open(meta))["versions"]["python"].split(".")[:2])
docker = Path("Dockerfile")
docker.write_text(re.sub(r"^FROM python:[\d.]+-slim", f"FROM python:{py}-slim", docker.read_text(), flags=re.M))
print(f"Server will use Python {py} (the same as Colab).")

create_repo(repo, repo_type="space", space_sdk="docker", exist_ok=True)
HfApi().upload_folder(folder_path=".", repo_id=repo, repo_type="space",
                      ignore_patterns=[".venv/*", "**/.venv/*", "**/__pycache__/*", "*.pyc", ".DS_Store"])
user, name = repo.split("/")
print(f"Uploaded. Hugging Face is now building the app (about 5-10 minutes the first time).")
print(f"Build log and app:  https://huggingface.co/spaces/{repo}")
print(f"Direct link:        https://{user.lower()}-{name.lower().replace('_', '-')}.hf.space")
