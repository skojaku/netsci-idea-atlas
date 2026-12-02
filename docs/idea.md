# From an adapter to an atlas

Most literature maps work the same way: embed each paper as a vector, project the vectors to 2D, and draw a scatter plot. The problem is that a point on the map is silent. If you click an empty gap between two clusters, a standard embedding can only show you the nearest existing papers—it cannot tell you what kind of idea sits in that gap.

**Idea Atlas** started from a simple question in our [Doc2LoRA embedding](https://skojaku.github.io/doc2lora-embedding/) project: *what if a paper's embedding was also a set of weights a language model could read?*

## Turning an adapter into a coordinate

In [Doc-to-LoRA](https://github.com/SakanaAI/doc-to-lora), a hypernetwork reads a document and outputs a small LoRA adapter for a language model. Normally, that adapter is a one-off patch: you load it to answer questions about that document, then throw it away.

We noticed that the hypernetwork's *pre-head representation*—the compact latent vector right before it is projected into LoRA weights—behaves like a semantic embedding:

1. **Similar papers produce similar weights**, so projecting those representations to 2D gives a clean topic map.
2. **You can do arithmetic on them.** Averaging or interpolating two papers' representations produces a valid adapter that blends their ideas (for example, *graphs* + *neural networks* decodes to *graph neural networks*).
3. **Any point can be decoded back into text.** Load a paper's weights into the language model and ask it what the paper is about—it answers from the weights alone, without seeing the original text. Click an empty spot on the map, mix the weights of the nearby papers, and the model will describe what sits in the gap.

## Making it concrete

Once the idea worked in Python, the next challenge was making it something anyone could open in a browser without needing a GPU server running behind it:

- **Define a real community, not a keyword list.** We chose network science, defined by 8,346 active researchers rather than a brittle topic filter, and mapped 668,426 of their papers.
- **Shrink the model and data to fit in a browser.** We switched to a 1.7B model (LFM3-1.7B), compressed each paper's embedding to ~13.8 KB using per-layer PCA and 4-bit quantization, and packed the whole 668k-paper atlas into a single zip file streamed on demand via HTTP range requests.
- **Add a lightweight LLM guide.** On top of decoding map points, we wired the same 1.7B model into a chat bar with a small tool-use LoRA so you can ask it to highlight topics, compare eras, follow an author, or explain a region—all running locally on your GPU via WebGPU.
