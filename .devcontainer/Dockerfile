FROM mcr.microsoft.com/devcontainers/python:1-3.12-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr-all \
    && rm -rf /var/lib/apt/lists/*
