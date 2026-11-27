#!/bin/zsh
# Cosmic Detector – start the app on a Mac.
# Double-click this file (or run:  zsh start_mac.command  in Terminal).
# It uses a Conda environment called "cosmic" with Python 3.13 (the same version as Colab).

cd "$(dirname "$0")/backend" || exit 1

# 1. find Conda
CONDA=""
for c in "$HOME/anaconda3" "$HOME/opt/anaconda3" "/opt/anaconda3" "/opt/homebrew/anaconda3" \
         "$HOME/miniconda3" "$HOME/opt/miniconda3" "/opt/miniconda3" "/opt/homebrew/Caskroom/miniconda/base"; do
  if [ -f "$c/etc/profile.d/conda.sh" ]; then CONDA="$c"; break; fi
done
if [ -z "$CONDA" ] && command -v conda >/dev/null 2>&1; then CONDA="$(conda info --base)"; fi
if [ -z "$CONDA" ]; then echo "Could not find Conda. Tell Claude what 'which conda' prints."; read; exit 1; fi
source "$CONDA/etc/profile.d/conda.sh"

# 2. make the "cosmic" environment with Python 3.13 the first time
if ! conda env list | grep -q "^cosmic "; then
  echo "Creating the 'cosmic' environment with Python 3.13 (first time only)..."
  conda create -n cosmic python=3.13 -y || { echo "conda create failed"; read; exit 1; }
fi
conda activate cosmic
echo "Using $(python --version) from $(which python)"

# 3. install the exact library versions from Colab (fast after the first time)
echo "Checking libraries (the first time downloads about 1-2 GB)..."
pip install -q -r models/requirements.txt || { echo "pip install failed: copy the lines above and send them to Claude"; read; exit 1; }

# 4. start the server and open the browser
echo "Starting Cosmic Detector at http://localhost:8000  (press Ctrl+C to stop)"
( sleep 10; open "http://localhost:8000" ) &
uvicorn app:app --port 8000
