"use strict";

function trackComposerViewport(dialog) {
    const scroller = dialog.querySelector(".composer-scroll");
    const viewport = window.visualViewport;
    let frame;

    function update() {
        if (!dialog.open) return;
        const webAppHeight = window.Telegram?.WebApp?.viewportHeight;
        const height = Math.min(
            viewport?.height || window.innerHeight,
            webAppHeight > 0 ? webAppHeight : window.innerHeight,
        );
        const top = viewport?.offsetTop || 0;
        dialog.style.setProperty("--composer-height", Math.floor(height) + "px");
        dialog.style.setProperty("--composer-top", Math.floor(top) + "px");
        dialog.style.setProperty("--composer-bottom", Math.max(0, window.innerHeight - top - height) + "px");

        const focused = document.activeElement;
        if (!scroller.contains(focused) || !focused.matches("input, select, textarea")) return;
        const field = (focused.closest("label") || focused).getBoundingClientRect();
        const visible = scroller.getBoundingClientRect();
        const overflow = field.bottom - visible.bottom + 8;
        const before = visible.top + 8 - field.top;
        if (overflow > 0) scroller.scrollTop += overflow;
        else if (before > 0) scroller.scrollTop -= before;
    }

    function schedule() {
        if (!dialog.open) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(update);
    }

    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.Telegram?.WebApp?.onEvent?.("viewportChanged", schedule);
    dialog.addEventListener("focusin", schedule);
    return update;
}

function createDishEditor({ request, edit, expire, handleAccessError, defaults, onSaved, onEdited, onAI, onHistory }) {
    const dialog = document.querySelector("#dish-editor");
    const form = dialog.querySelector("form");
    const close = dialog.querySelector(".entry-close");
    const title = dialog.querySelector("h2");
    const targetLabel = dialog.querySelector("header .entry-target");
    const status = dialog.querySelector(".entry-status");
    const submit = form.querySelector("[type=submit]");
    const preview = dialog.querySelector(".dish-preview");
    const fields = form.elements;
    const nutrientFields = form.querySelector(".dish-nutrients");
    const basisButtons = [...form.querySelectorAll("[data-basis]")];
    const errors = {
        invalid_entry: "Проверьте название, количество и показатели.",
        invalid_entry_time: "Такого местного времени нет. Выберите другое.",
        entry_request_conflict: "Данные изменились. Нажмите кнопку сохранения ещё раз.",
        entry_missing: "Приём пищи больше недоступен.",
        dish_changed: "Блюдо уже изменилось. Закройте форму и откройте его снова.",
        drink_requires_ml: "Объём напитка указывается в миллилитрах.",
        water_requires_ml: "Объём воды указывается в миллилитрах.",
    };
    const updateViewport = trackComposerViewport(dialog);
    const touched = new Set();
    let context;
    let basis;
    let attempt;
    let submitting = false;

    for (const [code, label] of Object.entries(editableMetricLabels)) {
        const field = numberField(label + (code === "calories" ? ", ккал" : ", г"), code);
        const input = field.querySelector("input");
        input.required = false;
        input.inputMode = "decimal";
        input.addEventListener("input", () => {
            touched.add(code);
            renderPreview();
        });
        nutrientFields.append(field);
    }

    function renderPreview() {
        const quantity = fields.quantity.valueAsNumber;
        const factor = basis === "per_100" ? quantity / 100 : 1;
        const calories = fields.calories.valueAsNumber * factor;
        const fiber = fields.fiber.valueAsNumber * factor;
        const parts = [];
        if (Number.isFinite(calories)) parts.push(formatAmount(calories, "calories"));
        if (Number.isFinite(fiber)) parts.push(formatAmount(fiber, "fiber") + " клетчатки");
        preview.textContent = quantity > 0 && parts.length ? "На порцию · " + parts.join(" · ") : "";
    }

    function setBasis(next) {
        if (next !== basis && fields.quantity.valueAsNumber > 0) {
            const quantity = fields.quantity.valueAsNumber;
            const factor = next === "portion" ? quantity / 100 : 100 / quantity;
            for (const code of Object.keys(editableMetricLabels)) {
                const value = fields[code].valueAsNumber * factor;
                if (Number.isFinite(value)) fields[code].value = Number(value.toFixed(6));
            }
        }
        basis = next;
        for (const button of basisButtons) button.setAttribute("aria-pressed", String(button.dataset.basis === basis));
        renderPreview();
    }

    function updateUnit() {
        basisButtons[0].textContent = "На 100 " + portionUnits[fields.unit.value];
        const beverage = form.querySelector(".dish-beverage");
        beverage.hidden = Boolean(context.dish) || fields.unit.value !== "ml";
        if (fields.unit.value !== "ml") fields.beverage.checked = false;
        if (context.dish) {
            const dish = context.dish;
            const useSavedValues = fields.unit.value === portionUnit(dish.unit) && dish.quantity > 0;
            if (useSavedValues) fields.quantity.value = dish.quantity;
            for (const code of Object.keys(editableMetricLabels)) {
                const value = useSavedValues && Number.isFinite(dish.metrics[code])
                    ? dish.metrics[code] * (basis === "per_100" ? 100 / dish.quantity : 1) : null;
                fields[code].value = value === null ? "" : Number(value.toFixed(6));
            }
            touched.clear();
        }
        renderPreview();
    }

    function open({ meal = null, dish = null, initial = null } = {}) {
        if (expire() || dialog.open || submitting) return;
        context = { meal, dish };
        const timing = initial || defaults();
        form.reset();
        fields.name.setCustomValidity("");
        attempt = undefined;
        status.textContent = "";
        title.textContent = dish ? "Редактировать блюдо" : "Добавить блюдо";
        targetLabel.textContent = dish ? dish.name + " · " + meal.time : meal ? "Приём пищи · " + meal.time : "Новая запись";
        form.querySelector(".entry-modes").hidden = Boolean(dish);
        form.querySelector(".dish-name-field").hidden = Boolean(dish);
        fields.name.disabled = Boolean(dish);
        form.querySelector(".entry-date-time").hidden = Boolean(meal);
        fields.local_date.disabled = fields.local_time.disabled = Boolean(meal);
        fields.local_date.value = timing.date;
        fields.local_time.value = timing.time;
        const savedUnit = portionUnit(dish?.unit);
        const savedPortion = form.querySelector(".dish-existing-portion");
        const hasUnsupportedPortion = !savedUnit && dish?.quantity != null && Boolean(dish.unit);
        savedPortion.hidden = !hasUnsupportedPortion;
        savedPortion.textContent = hasUnsupportedPortion ? "Сохранено: " + dish.quantity + " " + dish.unit : "";
        fields.unit.value = savedUnit || (dish?.water ? "ml" : "g");
        fields.unit.disabled = Boolean(dish?.water);
        submit.textContent = dish ? "Сохранить" : "Добавить блюдо";
        touched.clear();
        setBasis("per_100");
        updateUnit();
        dialog.showModal();
        dialog.querySelector(".composer-scroll").scrollTop = 0;
        updateViewport();
    }

    function clear() {
        if (dialog.open) dialog.close();
    }

    function switchMode(openMode) {
        if (submitting || expire()) return;
        const options = { meal: context.meal, initial: { date: fields.local_date.value, time: fields.local_time.value } };
        clear();
        openMode(options);
    }

    close.addEventListener("click", () => { if (!submitting) clear(); });
    dialog.addEventListener("cancel", event => { if (submitting) event.preventDefault(); });
    form.querySelector(".entry-ai").addEventListener("click", () => switchMode(onAI));
    form.querySelector(".entry-history").addEventListener("click", () => switchMode(onHistory));
    fields.unit.addEventListener("change", updateUnit);
    fields.quantity.addEventListener("input", renderPreview);
    fields.name.addEventListener("input", () => fields.name.setCustomValidity(""));
    for (const button of basisButtons) button.addEventListener("click", () => setBasis(button.dataset.basis));
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submitting || expire()) return;
        const { meal, dish } = context;
        const name = fields.name.value.trim();
        if (!dish && !name) {
            fields.name.setCustomValidity("Введите название блюда.");
            fields.name.reportValidity();
            return;
        }

        const quantity = fields.quantity.valueAsNumber;
        const unit = fields.unit.value;
        const metrics = {};
        for (const code of Object.keys(editableMetricLabels)) {
            const value = fields[code].valueAsNumber;
            if (dish && touched.has(code)) metrics[code] = Number.isFinite(value)
                ? value * (basis === "portion" ? 100 / quantity : 1) : null;
            else if (!dish && Number.isFinite(value)) metrics[code] = value;
        }
        const command = dish ? {
            action: "edit", entry_id: meal.id, item_id: dish.id, revision: dish.revision,
            quantity, unit, per_100: metrics,
        } : {
            action: "manual_dish", name, quantity, unit, basis, metrics,
            beverage: fields.beverage.checked,
            ...(meal ? { target_entry_id: meal.id } : { local_date: fields.local_date.value, local_time: fields.local_time.value }),
        };
        if (!dish) {
            const signature = JSON.stringify(command);
            if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
            command.request_id = attempt.id;
        }
        submitting = true;
        const controls = [close, ...fields].filter(control => !control.disabled);
        controls.forEach(control => { control.disabled = true; });
        status.textContent = "Сохраняю…";
        updateViewport();
        try {
            const result = await (dish ? edit(command) : request(command));
            if (expire() || handleAccessError(result)) return;
            if (result.response.ok) {
                clear();
                if (dish) await onEdited(result, dish.id);
                else await onSaved(result.payload.summary_date, meal);
            } else {
                const error = result.payload.error;
                if (error === "entry_request_conflict") attempt = undefined;
                status.textContent = errors[error] || "Не удалось сохранить блюдо. Проверьте введённые данные.";
                if (dish && (result.response.status === 404 || result.response.status === 409)) {
                    await onEdited();
                }
            }
        } catch {
            if (dialog.open) status.textContent = "Не удалось подтвердить сохранение. Попробуйте ещё раз.";
        } finally {
            submitting = false;
            controls.forEach(control => { control.disabled = false; });
            updateViewport();
        }
    });
    return { open, clear };
}
