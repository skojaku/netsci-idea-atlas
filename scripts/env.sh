# source me: LFM3-1.7B Doc2LoRA env for idea-atlas (one GPU per process; aster P2P is broken)
source ~/miniforge3/etc/profile.d/conda.sh; conda activate ${ENV:-idea-atlas}
export DOC2LORA_BASE_MODEL=/data2/projects/doc2lora-embedding/data/raw/models/LFM3-1.7B
# adopted model 2026-11-24: stage-3 DPO checkpoint-250
export DOC2LORA_CKPT=${CK:-/data2/projects/doc2lora-embedding/data/derived/output/lfm3/stage3/dpo/checkpoint-250/pytorch_model.bin}
export PYTHONPATH=/data2/projects/doc2lora-embedding/doc-to-lora-lfm3/src
export D2L_SHARE_CTX_ENCODER=1 D2L_LOAD_DEVICE=cuda NCCL_P2P_DISABLE=1
export CUDA_VISIBLE_DEVICES=${GPU:-0}
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
