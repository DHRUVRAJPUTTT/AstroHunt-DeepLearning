# Recipe for the server box. Hugging Face builds this on THEIR computers: you don't need Docker installed.
# deploy_to_hf.py sets the Python version below to the one Colab used (from backend/models/meta.json).
FROM python:3.13-slim

# Hugging Face runs apps as a normal user (id 1000), not as admin
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user PATH=/home/user/.local/bin:$PATH PYTHONUNBUFFERED=1 TF_CPP_MIN_LOG_LEVEL=2
WORKDIR /home/user/app

# 1. install the exact library versions saved by the notebook (Step 31)
COPY --chown=user backend/models/requirements.txt backend/models/requirements.txt
RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir -r backend/models/requirements.txt

# 2. copy the app: server code, trained models and the web page
COPY --chown=user backend backend
COPY --chown=user frontend frontend

WORKDIR /home/user/app/backend
EXPOSE 7860
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "7860"]
