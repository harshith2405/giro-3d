import { readFiledLayerSources } from "../services/workspaceDrawings.js";

/**
 * Wires the workspace "Add layer" modal to either draw a new feature or assemble a layer from existing drawings.
 * @param {Function} getBook - Returns the active workspace drawing book.
 * @param {Function} draw - Starts map drawing mode for a new layer.
 * @param {Function} create - Creates a layer from picked drawing records.
 */
export function initLayerDialog(getBook, draw, create) {
  const dialog = document.getElementById("wsLayerDialog");
  const kind = document.getElementById("wsLayerKind");
  const name = document.getElementById("wsLayerName");
  const choices = document.getElementById("wsLayerChoices");
  const submit = document.getElementById("wsCreateLayer");
  /** Returns the selected layer source mode ("draw" or "pick"). */
  const source = () => dialog.querySelector('input[name="wsLayerSource"]:checked').value;
  let request = 0;
  let candidates = [];

  /**
   * Collects the drawing records corresponding to checked picker inputs.
   * @returns {Array<object>} Selected candidate records.
   */
  function picked() {
    return [...choices.querySelectorAll("input:checked")].map(input => candidates[Number(input.value)]);
  }

  /**
   * Populates the drawing picker by merging current book rows with filed S3 drawings for the chosen kind.
   * Guards against stale async results using a monotonic `request` token if the user switches kind or closes the dialog.
   */
  async function listChoices() {
    const token = ++request;
    const book = getBook();
    const selecting = source() === "pick";
    choices.hidden = !selecting;
    submit.disabled = selecting;
    submit.textContent = selecting ? "Add layer" : "Start drawing";
    choices.replaceChildren();
    if (!selecting) return;
    const featureKind = kind.value;
    const recent = [...book.rows.values(), ...book.recent.values()].filter(r => r.kind === featureKind);
    choices.textContent = "Loading drawings…";
    let filed = [], failed = false;
    try {
      filed = await readFiledLayerSources(book.project, featureKind);
    } catch {
      failed = true;
    }
    if (token !== request || book !== getBook() || !dialog.open) return;
    candidates = [...recent, ...filed].sort((a, b) => a.name.localeCompare(b.name));
    choices.replaceChildren();
    for (const [index, record] of candidates.entries()) {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = featureKind === "Point" ? "checkbox" : "radio";
      input.name = "wsChosenDrawing";
      input.value = index;
      row.append(input, document.createTextNode(record.folder ? record.folder + " / " + record.name : record.name));
      choices.append(row);
    }
    if (!candidates.length) choices.textContent = "No matching drawings. Choose Draw on map to create one.";
    if (failed) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Retry loading filed drawings";
      retry.onclick = listChoices;
      choices.append(retry);
    }
  }

  document.getElementById("wsAddLayer").onclick = () => {
    if (!getBook()) return;
    dialog.querySelector("form").reset();
    name.setCustomValidity("");
    dialog.showModal();
    listChoices();
    name.focus();
  };
  choices.onchange = () => { submit.disabled = !picked().length; };
  kind.onchange = listChoices;
  dialog.querySelectorAll('[name="wsLayerSource"]').forEach(input => { input.onchange = listChoices; });
  name.oninput = () => name.setCustomValidity("");
  dialog.querySelector("form").onsubmit = e => {
    if (e.submitter?.value === "cancel") return;
    e.preventDefault();
    const title = name.value.trim();
    if (!title) {
      name.setCustomValidity("Enter a layer name.");
      name.reportValidity();
      return;
    }
    const members = picked();
    if (source() === "pick" && !members.length) return;
    dialog.close();
    if (source() === "pick") create(title, kind.value, members);
    else draw(title, kind.value);
  };
}

