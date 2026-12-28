const status = document.querySelector("#move-status");
const lists = ["#day-list tbody", "#ideas tbody"];
let moving = false;

document.addEventListener("submit", async (event) => {
  const form = event.target;
  const button = event.submitter;
  if (!form.matches("form[data-admin-move]") || !button || event.defaultPrevented) return;
  event.preventDefault();
  if (moving) return;

  moving = true;
  form.setAttribute("aria-busy", "true");
  const rowId = form.closest("tr").id;
  const previousError = form.closest("td").querySelector(".move-error");
  previousError?.remove();
  status.textContent = "";

  try {
    const body = new URLSearchParams(new FormData(form, button));
    const response = await fetch(form.action, { method: "POST", body });
    const url = new URL(response.url);
    if (!response.ok || !response.redirected || url.origin !== location.origin || url.pathname !== "/admin") {
      throw new Error("Unexpected move response");
    }

    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const flash = page.querySelector(".flash");
    const dayList = page.querySelector(lists[0]);
    if (!flash || !dayList) throw new Error("Missing move result");

    const hadFocus = form.contains(document.activeElement);
    if (form.dataset.adminMove === "day") {
      document.querySelector(lists[0]).replaceWith(dayList);
    }

    const ideas = document.querySelector(lists[1]);
    const updatedIdeas = page.querySelector(lists[1]);
    if (ideas && updatedIdeas) {
      for (const row of updatedIdeas.rows) {
        const select = row.querySelector("select[name=day]");
        const oldSelect = document.getElementById(row.id)?.querySelector("select[name=day]");
        if (!select || !oldSelect) continue;
        const defaultOption = Array.from(oldSelect.options).find((option) => option.defaultSelected) ?? oldSelect.options[0];
        if (oldSelect.value !== defaultOption?.value && Array.from(select.options).some((option) => option.value === oldSelect.value)) {
          select.value = oldSelect.value;
        }
      }
      ideas.replaceWith(updatedIdeas);
    }

    const destinationId = form.dataset.adminMove === "day" ? `admin-day-${url.searchParams.get("day")}` : rowId;
    const destination = document.getElementById(destinationId);
    if (hadFocus) {
      const nextButton = destination?.querySelector(`[data-admin-move] button[value="${button.value}"]:enabled`)
        ?? destination?.querySelector("[data-admin-move] button:enabled");
      nextButton?.focus({ preventScroll: true });
    }
    if (flash.classList.contains("error")) {
      showError(destination?.lastElementChild, flash.textContent.trim());
    } else {
      status.textContent = flash.textContent.trim();
    }
  } catch {
    showError(document.getElementById(rowId)?.lastElementChild, "移動結果を確認できませんでした。再読み込みして順番を確認してください。");
  } finally {
    form.removeAttribute("aria-busy");
    moving = false;
  }
});

function showError(cell, message) {
  if (!cell) {
    status.textContent = message;
    return;
  }
  const error = document.createElement("div");
  error.className = "small err move-error";
  error.setAttribute("role", "alert");
  cell.append(error);
  error.textContent = message;
}
