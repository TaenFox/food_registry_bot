from __future__ import annotations

from datetime import datetime

from sqlalchemy.orm import Session

from food_registry_bot.db.models import Entry, EntryItem, EntryType
from food_registry_bot.db.repositories import (
    EntryItemCreate,
    EntryItemMetricRepository,
    EntryItemMetricValue,
    EntryRepository,
)
from food_registry_bot.nutrition.contract import SUPPORTED_NUTRITION_METRIC_CODES
from food_registry_bot.nutrition.journal_adapter import preserve_entry_item_source_facts


def copy_food_items(
    session: Session,
    *,
    user_id: int,
    occurred_at: datetime,
    portions: list[tuple[EntryItem, int | None]],
    entry_type: EntryType = EntryType.FOOD,
    target_entry: Entry | None = None,
) -> Entry:
    repository = EntryRepository(session)
    entry = target_entry
    if entry is None:
        entry = repository.create(user_id=user_id, entry_type=entry_type, occurred_at=occurred_at)
    else:
        preserve_entry_item_source_facts(entry)
        if entry_type is EntryType.FOOD:
            entry.entry_type = EntryType.FOOD
    added = repository.append_items(
        entry, [
            EntryItemCreate(
                name=item.name,
                quantity=item.quantity if quantity is None else quantity,
                unit=item.unit,
                confidence=item.confidence,
                source_type=item.source_type,
            )
            for item, quantity in portions
        ],
    )
    metrics = EntryItemMetricRepository(session)
    for target, (source, quantity) in zip(added, portions):
        facts = source.source_facts or {}
        target.source_facts = {key: facts[key] for key in ("beverage", "manual_metrics") if key in facts}
        ratio = quantity / source.quantity if quantity is not None and source.quantity else 1
        values = []
        for metric in source.metrics:
            if metric.metric is None:
                continue
            code = metric.metric.code
            value = metric.value
            if ratio != 1 and code in SUPPORTED_NUTRITION_METRIC_CODES:
                value = round(value * ratio, 4)
            values.append(EntryItemMetricValue(code=code, value=value, confidence=metric.confidence))
        if values:
            metrics.upsert_metrics(entry_item_id=target.id, metric_values=values)
    return entry
