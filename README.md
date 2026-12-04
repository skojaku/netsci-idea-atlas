# Idea Atlas: Network Science

<img width="1708" height="911" alt="Screenshot 2026-12-01 at 10 59 37 PM" src="https://github.com/user-attachments/assets/1a110034-826d-4aa7-86cc-1e131ad90f5a" />


This is an interactive  **conversational map** of more than 668k papers from people working in Network Science. Each dot in this map is an LLM with a paper baked into its parameters. You can build an LLM from any point on this map, even if there is no paper at that point, and talk with the LLM populated from the selected point to understand what the idea is about (hence conversational) at the particular point. The LLM runs in your browser on the fly, so that the data stays local. 

Note that this is a proof-of-concept stage. The LLM is a 1.7B model based on LFM3 1.7B. This particular model is very capable, but take its output with a grain of salt. We are working on making it more reliable. 

**Open the map: <https://skojaku-idea-atlas.static.hf.space/helios.html>**



https://github.com/user-attachments/assets/a9087a61-781f-47c4-ba86-d726915ae25f


*Click the animation for the 74-second demo video.*

## How it works, in plain terms



**This is not retrieval (RAG).** When you talk to the map, no paper text is searched for and nothing is pasted into the prompt. The model answers from its own weights, which have been changed to stand for a place on the map.

1. **A paper becomes a small patch for the LLM.** A helper network reads one paper, once, and writes a set of numbers (a LoRA: a small patch on the LLM's weights). With the patch applied, the LLM talks about that paper as if it had read it, but the paper's text is never given to it. This is [Doc2LoRA](https://skojaku.github.io/doc2lora-embedding/).
2. **The patch is the paper's address.** One paper gives one set of numbers, and one dot. Papers on similar topics get similar numbers, so they sit near each other. The map is a 2-D drawing of these numbers.
3. **Numbers can be mixed.** Click an empty spot: the app takes the 8 papers around it and blends their patches, closer papers counting more. The blend is a patch for an idea that sits *between* those papers. No paper may exist there, so there is nothing to look up.
4. **Then you talk to the patched LLM.** It runs in your browser (WebGPU). It answers from the patch alone, so it can describe the kind of work around a spot but can also make up titles, names and numbers. Check anything specific against the papers.

## Requirements

1. Browser supporting WebGPU (e.g., Chrome, Brave, and Chromium-based browsers). Safari is not supported. 
2. GPU or NPU (tested on M5 and M2). 

## How to use the map. 

1. Open the link: [https://skojaku-idea-atlas.static.hf.space/helios.html](https://skojaku-idea-atlas.static.hf.space/helios.html>)
2. On first visit you see an **Open an atlas** screen: click the card *Network science (people)*. The app then downloads the map data, along with the LLM, about 10 GB (9.8 GB). The line under the app name, top left, reads *Downloading the model…* while it works and *Ready · model ready on your GPU* when you can decode. This will be cached, so it's a one-time cost. 
3. Check how to use it: Demo ([Demo.mp4](media/demo.mp4))


**Semantic axes.** Under "semantic axes…" you describe the two ends of an axis in a few words (e.g. *mathematical
theory and proofs* vs *empirical analysis of real data*). The page embeds those words in your browser with the same
model as the papers, scores every paper by how much closer it is to one end than the other
([SemAxis](https://aclanthology.org/P18-1228/)), and moves the papers onto one or two such axes. Paired agents can do the
same and read back checks on the axis (see `web/pair.md`). The papers' embeddings ship as a 256-dimension compressed
summary (`atlas-netsci.semaxis.bin`, 181 MB, downloaded the first time); its scores correlate about 0.98 with exact ones.

## Data and Model 

| | |
|---|---|
| Map (web app) | <https://skojaku-idea-atlas.static.hf.space/helios.html> |
| Data & model files | <https://huggingface.co/datasets/skojaku/idea-atlas-data> |
| Method paper | <https://arxiv.org/abs/2609.38374> |
| Project page | <https://skojaku.github.io/doc2lora-embedding/> |


## Why did we make this?

It's born out of my curiosity. How do people select topics over time, and how does one idea relate to another? Knowing this would be fun and useful for making career decisions. 

Mapping science has a long history, and many maps of the scientific landscape already exist. These maps help us understand the current state of research. I want to use them for something more: generating new ideas. To do that, I want to converse with the map, such as asking questions and exploring the gaps and boundaries between fields to discover what ideas might come next.  

That's why we created [Doc2LoRA Embedding](https://skojaku.github.io/doc2lora-embedding/). Roughly speaking, the tool bakes a document into an LLM's weights so that an LLM without the doc can speak about the document as if the document were given. We take the LLM's weights and flatten them into a vector.  This conversation---from an LLM to a vector---is bijective so that we can build an LLM from any vector in this space. For example, 

- Take a cluster of papers. Compute its center and populate an LLM. We can ask what the cluster of papers is about, such as keywords, research questions, problem domains, etc. 
 - Take two papers A and B. We can take a midpoint, populate an LLM, and have it discuss an idea that mixes two ideas from papers A and B. 

## Dataset

We selected the publications as follows. Note that paper selection is very subjective, given my limited knowledge and the interdisciplinary nature of Network Science. Take this as a biased perspective of Network Science research. 

Because network science spans physics, CS, sociology, and biology, we defined the field by 8,346 active authors and kept all 668,426 of their abstract-bearing papers from OpenAlex. Each paper is embedded, laid out with UMAP, auto-labeled by the model, quantized to 4-bit codes (13.8 KB/paper), and packed into a single 5.1 GB zip (`atlas-netsci.zip`, [format spec](docs/package-format.md)) streamed by byte range.
See Constructing the database ([`docs/database.md`](docs/database.md)) for details. 


## Repository layout

```text
web/        Static web app: helios.html, helios-app.js (map + chat rails), model.js (WebGPU ONNX), package.js (range-read zip)
corpus/     Author & paper selection from OpenAlex (milestones, scripts 00-05, NOTE.md)
pipeline/   Abstract filtering, embedding, UMAP layout, region naming, packaging, HF Space deploy
server/     PyTorch reference loader (lfm3_common.py) used during embedding (plus legacy server app)
exps/       Design notes & benchmarks: compression, ONNX export, and tool_lora training
docs/       Short guides: idea, training, database, llm-guide, package-format, local-server
scripts/    Helper scripts for multi-GPU runs and screenshots
media/      Demo video, preview GIF, and poster
```

## Run it yourself

Using the map requires only a browser (WebGPU for decoding/chat; search and browsing work anywhere).-  Rebuilding by yourself requires an OpenAlex snapshot, a multi-GPU machine, and the Doc2LoRA checkpoint (update machine paths in `scripts/env.sh` first):

```bash
# 1. corpus      (corpus/scripts/00..05, see corpus/NOTE.md)
# 2. abstracts   python pipeline/prepare_netsci.py ... && python pipeline/subset.py ...
# 3. embeddings  scripts/embed_all_gpus.sh data/netsci_clean 4
# 4. layout      python pipeline/layout.py --data data/netsci_clean
# 5. package python pipeline/package.py ...
# 6. axes     python pipeline/semaxis_pack.py --papers <package papers.parquet> --shards data/netsci_clean/emb --pool all \
#                 --out <next to the zip>/atlas-netsci.semaxis.bin   (+ encoder.onnx in the dataset's model/)
#    deploy      python pipeline/deploy_space.py --data skojaku/idea-atlas-data --space skojaku/idea-atlas
```

## Data, licenses & limits

- **Licenses:** Paper metadata is from OpenAlex (CC0; abstract copyright remains with authors/publishers). Model files and repository code are under the LFM Open License v1.0 ([`LICENSE-LFM`](LICENSE-LFM)). Vendored Helios Web code under `web/vendor/` is MIT.
- **Limits:** Only papers with abstracts are mapped, and only the top half (334,213 papers by zoom level/citations) carry a compressed code for decoding. Sociological social-network analysis is under-covered (61% of *Social Networks* authors), and some OpenAlex homonym noise remains.

## Acknowledgements

This map stands on two pieces of other people's work. Thank you.

<table>
<tr>
<td align="center" width="50%"><a href="https://www.liquid.ai/"><img src="media/credits/liquid-ai.png" height="90" alt="Liquid AI"></a><br><b>Liquid AI, LFM3-1.7B</b><br>The language model behind every dot and every answer. Small enough to run in a browser tab, and open under the LFM Open License.</td>
<td align="center" width="50%"><a href="https://heliosweb.io/"><img src="media/credits/helios-logo.svg" height="90" alt="Helios Web"></a><br><b>Helios Web (Filipi Nascimento Silva)</b><br>The renderer that draws and filters the 668k-point map smoothly in the browser (MIT).</td>
</tr>
</table>

Paper data come from [OpenAlex](https://openalex.org/). LFM and Liquid AI are trademarks of Liquid AI, Inc.; the logos are shown here only to credit them.
