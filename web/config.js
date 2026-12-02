// Where the browser version finds its files. Empty here (files next to the page: catalog.json,
// model/); the hosted copy (pipeline/deploy_space.py) sets the Hugging Face URLs, pinned to a commit.
//   packages:  [{field, url, papers, bytes}]   the atlases offered in the picker (else catalog.json)
//   modelBase: URL of the folder with decoder_*.onnx, head*.onnx (+ .data)
window.ATLAS_CONFIG = window.ATLAS_CONFIG || {};
