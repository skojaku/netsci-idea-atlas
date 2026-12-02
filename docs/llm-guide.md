# Hooking up the LLM as a guide

Everything in the web app runs locally in your browser—map rendering via [Helios Web](https://heliosweb.io) and language-model inference via **ONNX Runtime Web (WebGPU)** (`web/model.js`, `web/helios-app.js`). There is no backend server.

The same 1.7B model (`LFM3-1.7B`, int8) plays two roles: **reading points on the map** (via Doc2LoRA weights) and **driving the map from chat** (via `tool_lora` + deterministic rails).

## 1. Reading the map (decoding from weights)

When you interact with the map, `web/package.js` fetches the relevant 4-bit codes by byte range from `atlas-netsci.zip`, `web/model.js` runs them through the folded hypernetwork head (`head*.onnx`) to produce LoRA `At`/`B` matrices, and the decoder (`decoder_q8*.onnx`) generates text with those weights loaded—without seeing the paper's text:

- **Click a paper:** Its compressed code is expanded to a 192×512 embedding, converted to LoRA weights, and decoded. (Papers without a code fall back to putting their title/abstract in the prompt.)
- **Click an empty spot:** We find the 8 nearest coded papers, solve for weights summing to 1 that reconstruct the click's 2D position from theirs, and mix their embeddings with those weights before decoding. (By default, negative weights are allowed so you can see where extrapolation breaks down; an option clamps weights to non-negative.)
- **Shift-drag a box:** Averages the embeddings of the papers inside the box (sampling up to 128 if there are more) and decodes the blend.
- **Search text:** Runs your query through the ONNX encoder (`hidden.8..23`), places it on the map, and decodes it like a point.

## 2. Chatting with the map ("rails" + `tool_lora`)

To let users control the map in plain English (*"compare epidemic with brain up to 2010"*, *"highlight papers by Petter Holme, then reset"*), we avoided free-form JSON generation, which is brittle at 1.7B. Instead, `web/helios-app.js` uses a lightweight state machine ("rails") backed by `model/tool_lora.bin` (`web/model.js`):

1. **Split & classify:** A user message is split into parts. For each part, the model—with `tool_lora` active—picks whether the part is a **map command**, a **question in words**, or **nothing** (greetings/thanks).
2. **Guided slots ("choose" & "extract"):** For a map command, the rails ask short multiple-choice or span-extraction steps (`control` → `find` / `select` / `compare` / `years` / `dots` / `colour` / `open` / `reset` / `cannot`). The model scores candidate options by whole-option log-probability (`AtlasModel.choose`) or extracts exact spans (`AtlasModel.extract`).
3. **Execute & answer:** Map commands immediately update the Helios view (filtering years, highlighting sets, running density comparisons). Any leftover question part is answered in plain text by the base model (`tool_lora` off) grounded in the current paper, box, or region.
4. **Graceful fallback:** If `tool_lora.bin` is missing or disabled (`?tool=0`), the exact same rails still run using the base LFM3-1.7B model.

*(If you want to run inference on a Python GPU server instead of WebGPU, see [`local-server.md`](local-server.md) for the earlier server-based setup.)*
