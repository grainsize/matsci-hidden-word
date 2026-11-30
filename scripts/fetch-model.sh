#!/usr/bin/env bash
set -euo pipefail
model=Xenova/multilingual-e5-small
revision=761b726dd34fb83930e26aab4e9ac3899aa1fa78
destination="${EMBEDDING_CACHE_DIR:-/tmp/matsci-model}/$model"
mkdir -p "$destination/onnx"
for file in config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx; do
  if [[ ! -s "$destination/$file" ]]; then
    curl --fail --silent --show-error --location --retry 2 \
      "https://huggingface.co/$model/resolve/$revision/$file?download=true" \
      --output "$destination/$file.part"
    mv "$destination/$file.part" "$destination/$file"
  fi
done
