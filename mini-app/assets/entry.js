"use strict";

function createEntryView({ request, handleAccessError, expire, defaults, onSaved, onHistory, onManual }) {
    const dialog = document.querySelector("#entry-composer");
    const form = dialog.querySelector("form");
    const close = dialog.querySelector(".entry-close");
    const status = form.querySelector(".entry-status");
    const text = form.elements.meal;
    const date = form.elements.local_date;
    const time = form.elements.local_time;
    const updateViewport = trackComposerViewport(dialog);
    const errors = {
        invalid_entry: "Проверьте описание, дату и время.",
        entry_missing: "Приём пищи больше недоступен.",
        invalid_entry_time: "Такого местного времени нет. Выберите другое.",
        entry_request_conflict: "Описание изменилось. Нажмите «Записать» ещё раз.",
        not_a_food_record: "Опишите, что съели или выпили.",
        entry_not_recognized: "Не удалось распознать запись. Попробуйте уточнить описание.",
        entry_nutrition_failed: "Не удалось рассчитать состав записи. Попробуйте ещё раз.",
        entry_provider_unavailable: "Провайдер недоступен. Проверьте настройки через /provider в боте.",
        trial_expired: "Пробный доступ к ИИ завершён. Дневник и повтор записей доступны.",
    };
    let submitting = false;
    let attempt;
    let meal;

    function open({ meal: target = null, initial = null } = {}) {
        if (expire() || dialog.open) return;
        if (target?.id !== meal?.id) clear();
        meal = target;
        if (initial || (!text.value.trim() && !attempt)) {
            const timing = initial || defaults();
            date.value = timing.date;
            time.value = timing.time;
        }
        form.querySelector(".entry-date-time").hidden = Boolean(meal);
        date.disabled = time.disabled = Boolean(meal);
        dialog.querySelector("h2").textContent = meal ? "Добавить блюдо" : "Новая запись";
        dialog.querySelector(".entry-target").textContent = meal ? "Приём пищи · " + meal.time : "";
        dialog.showModal();
        updateViewport();
    }

    function clear() {
        if (dialog.open) dialog.close();
        form.reset();
        text.setCustomValidity("");
        attempt = undefined;
        meal = undefined;
        status.textContent = "";
    }

    close.addEventListener("click", () => {
        if (!submitting) dialog.close();
    });
    function switchMode(callback) {
        if (submitting || expire()) return;
        const options = { meal, initial: { date: date.value, time: time.value } };
        dialog.close();
        callback(options);
    }
    form.querySelector(".entry-history").addEventListener("click", () => switchMode(onHistory));
    form.querySelector(".entry-manual").addEventListener("click", () => switchMode(onManual));
    dialog.addEventListener("cancel", event => {
        if (submitting) event.preventDefault();
    });
    text.addEventListener("input", () => text.setCustomValidity(""));
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submitting || expire()) return;
        const description = text.value.trim();
        if (!description) {
            text.setCustomValidity("Введите описание записи.");
            text.reportValidity();
            return;
        }

        submitting = true;
        const controls = [close, ...form.elements].filter(control => !control.disabled);
        controls.forEach(control => { control.disabled = true; });
        status.textContent = "Распознаю и сохраняю…";
        try {
            const command = { text: description, ...(meal
                ? { target_entry_id: meal.id }
                : { local_date: date.value, local_time: time.value }) };
            const signature = JSON.stringify(command);
            if (attempt?.signature !== signature) {
                attempt = { signature, id: crypto.randomUUID() };
            }
            const result = await request({ ...command, request_id: attempt.id });
            if (expire() || handleAccessError(result)) return;
            if (result.response.ok) {
                const target = meal;
                clear();
                await onSaved(result.payload.summary_date, target);
            } else {
                if (result.payload.error === "entry_request_conflict") attempt = undefined;
                status.textContent = result.payload.message || errors[result.payload.error]
                    || "Не удалось подтвердить запись. Попробуйте ещё раз.";
            }
        } catch {
            if (dialog.open) status.textContent = "Не удалось подтвердить запись. Попробуйте ещё раз.";
        } finally {
            submitting = false;
            controls.forEach(control => { control.disabled = false; });
        }
    });

    return { open, clear };
}
