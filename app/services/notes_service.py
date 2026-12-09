from __future__ import annotations

import time
import re
from typing import Any, Dict, List, Optional

from app.config import NOTION_DBID_NOTES
from app.services.notion_service import _query_all_pages, notion


_schema_cache: Dict[str, Any] = {"expires": 0.0, "value": None}
_tag_cache: Dict[str, Any] = {"expires": 0.0, "value": None}
EDITABLE_BLOCK_TYPES = {
    "paragraph",
    "heading_1",
    "heading_2",
    "heading_3",
    "bulleted_list_item",
    "numbered_list_item",
    "to_do",
    "quote",
    "callout",
    "code",
    "toggle",
}


def _plain_text(items: Any) -> str:
    if not isinstance(items, list):
        return ""
    return "".join(str(item.get("plain_text") or "") for item in items if isinstance(item, dict))


def _database_and_source() -> tuple[str, str]:
    if not NOTION_DBID_NOTES:
        raise ValueError("NOTION_DBID_NOTES is not configured")
    database = notion.databases.retrieve(database_id=NOTION_DBID_NOTES)
    sources = database.get("data_sources", []) if isinstance(database, dict) else []
    if not sources:
        raise ValueError("The notes database has no accessible data source")
    return str(NOTION_DBID_NOTES), str(sources[0]["id"])


def _schema() -> Dict[str, Any]:
    now = time.time()
    if _schema_cache["value"] and _schema_cache["expires"] > now:
        return _schema_cache["value"]
    database_id, source_id = _database_and_source()
    source = notion.data_sources.retrieve(data_source_id=source_id)
    properties = source.get("properties", {}) if isinstance(source, dict) else {}
    tag_property = properties.get("Tag", {})
    relation = tag_property.get("relation", {}) if tag_property.get("type") == "relation" else {}
    value = {
        "database_id": database_id,
        "source_id": source_id,
        "tag_source_id": relation.get("data_source_id"),
        "properties": properties,
    }
    _schema_cache.update(value=value, expires=now + 300)
    return value


def _property_options(name: str) -> List[Dict[str, str]]:
    prop = _schema()["properties"].get(name, {})
    body = prop.get(prop.get("type"), {})
    return [
        {"name": str(item.get("name") or ""), "color": str(item.get("color") or "default")}
        for item in body.get("options", [])
    ]


def _title_from_page(page: Dict[str, Any]) -> str:
    properties = page.get("properties", {})
    prop = properties.get("Name", {})
    if prop.get("type") != "title":
        prop = next((value for value in properties.values() if value.get("type") == "title"), {})
    return _plain_text(prop.get("title", [])) or "بدون عنوان"


def _relation_ids(prop: Dict[str, Any]) -> List[str]:
    return [str(item["id"]) for item in prop.get("relation", []) if item.get("id")]


def _select_names(prop: Dict[str, Any]) -> List[str]:
    prop_type = prop.get("type")
    if prop_type == "multi_select":
        return [str(item.get("name") or "") for item in prop.get("multi_select", [])]
    if prop_type in {"select", "status"}:
        item = prop.get(prop_type)
        return [str(item.get("name") or "")] if item else []
    return []


def _formula_text(prop: Dict[str, Any]) -> str:
    value = prop.get("formula", {})
    value_type = value.get("type")
    raw = value.get(value_type) if value_type else None
    return "" if raw is None else str(raw)


def _note_count(prop: Dict[str, Any]) -> Optional[int]:
    text = _formula_text(prop)
    match = re.search(r"\d+", text.replace(",", ""))
    return int(match.group(0)) if match else None


def _tag_data(force: bool = False) -> Dict[str, Any]:
    now = time.time()
    if not force and _tag_cache["value"] and _tag_cache["expires"] > now:
        return _tag_cache["value"]
    source_id = _schema().get("tag_source_id")
    if not source_id:
        value = {"items": [], "tree": [], "by_id": {}}
        _tag_cache.update(value=value, expires=now + 300)
        return value
    rows = _query_all_pages(notion.data_sources.query, {"data_source_id": source_id})
    items: List[Dict[str, Any]] = []
    for page in rows:
        props = page.get("properties", {})
        parent_ids = _relation_ids(props.get("Parent item", {}))
        if not parent_ids:
            parent_ids = _relation_ids(props.get("Parent Tags", {}))
        item = {
            "id": str(page.get("id") or ""),
            "name": _title_from_page(page),
            "parent_id": parent_ids[0] if parent_ids else None,
            "main_topic_ids": _relation_ids(props.get("Main Topic", {})),
            "description": _plain_text(props.get("Description", {}).get("rich_text", [])),
            "favorite": bool(props.get("Favorite", {}).get("checkbox")),
            "private": bool(props.get("Private", {}).get("checkbox")),
            "archived": bool(props.get("Archived", {}).get("checkbox")),
            "note_count": _note_count(props.get("Note Count", {})),
        }
        items.append(item)
    by_id = {item["id"]: item for item in items}
    children: Dict[Optional[str], List[Dict[str, Any]]] = {}
    for item in items:
        parent_id = item["parent_id"] if item["parent_id"] in by_id else None
        children.setdefault(parent_id, []).append(item)
    for group in children.values():
        group.sort(key=lambda item: (not item["favorite"], item["name"].casefold()))

    def branch(item: Dict[str, Any], seen: set[str]) -> Dict[str, Any]:
        if item["id"] in seen:
            return {**item, "children": []}
        next_seen = {*seen, item["id"]}
        return {
            **item,
            "children": [branch(child, next_seen) for child in children.get(item["id"], [])],
        }

    value = {
        "items": items,
        "tree": [branch(item, set()) for item in children.get(None, [])],
        "by_id": by_id,
    }
    _tag_cache.update(value=value, expires=now + 300)
    return value


def get_notes_schema() -> Dict[str, Any]:
    return {
        "statuses": _property_options("Status"),
        "types": _property_options("Type"),
        "authors": _property_options("Author"),
        "tags": _tag_data()["items"],
        "tag_tree": _tag_data()["tree"],
    }


def update_note_options(field: str, options: List[Dict[str, str]]) -> Dict[str, Any]:
    """Update select/status options on the actual Notion notes data source."""
    mapping = {
        "statuses": ("Status", "status"),
        "types": ("Type", "multi_select"),
        "authors": ("Author", "multi_select"),
    }
    if field not in mapping:
        raise ValueError("Unsupported notes option field")
    property_name, property_type = mapping[field]
    allowed_colors = {"default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"}
    normalized: List[Dict[str, str]] = []
    seen: set[str] = set()
    for item in options:
        name = str(item.get("name") or "").strip()
        key = name.casefold()
        if not name or key in seen:
            continue
        seen.add(key)
        color = str(item.get("color") or "default")
        normalized.append({"name": name[:100], "color": color if color in allowed_colors else "default"})
    if not normalized:
        raise ValueError("At least one option is required")
    notion.data_sources.update(
        data_source_id=_schema()["source_id"],
        properties={property_name: {property_type: {"options": normalized}}},
    )
    _schema_cache.update(value=None, expires=0.0)
    return get_notes_schema()


def _serialize_note(page: Dict[str, Any], tag_names: Dict[str, str]) -> Dict[str, Any]:
    props = page.get("properties", {})
    tag_ids = _relation_ids(props.get("Tag", {}))
    status_names = _select_names(props.get("Status", {}))
    date_value = props.get("Date_", {}).get("date") or {}
    return {
        "id": str(page.get("id") or ""),
        "title": _title_from_page(page),
        "url": page.get("url"),
        "status": status_names[0] if status_names else "",
        "types": _select_names(props.get("Type", {})),
        "authors": _select_names(props.get("Author", {})),
        "tag_ids": tag_ids,
        "tags": [{"id": tag_id, "name": tag_names.get(tag_id, "تگ ناشناخته")} for tag_id in tag_ids],
        "favorite": bool(props.get("Favorite", {}).get("checkbox")),
        "pin": bool(props.get("Pin", {}).get("checkbox")),
        "private": bool(props.get("Private", {}).get("checkbox")),
        "archived": bool(props.get("Archived", {}).get("checkbox")),
        "date": date_value.get("start"),
        "created_time": page.get("created_time"),
        "last_edited_time": page.get("last_edited_time"),
        "external_url": props.get("URL", {}).get("url"),
        "more": _plain_text(props.get("More...", {}).get("rich_text", [])),
        "files": props.get("Files", {}).get("files", []),
        "programming_session_ids": _relation_ids(props.get("Programming Session", {})),
        "jalali_date": _formula_text(props.get("Date", {})),
        "edited_label": _formula_text(props.get("Edited", {})),
    }


def query_notes(
    search: str = "",
    statuses: Optional[List[str]] = None,
    note_types: Optional[List[str]] = None,
    authors: Optional[List[str]] = None,
    tag_id: Optional[str] = None,
    tag_ids: Optional[List[str]] = None,
    favorite: Optional[bool] = None,
    archived: bool = False,
    sort: str = "edited_desc",
    page_size: int = 20,
    cursor: Optional[str] = None,
) -> Dict[str, Any]:
    filters: List[Dict[str, Any]] = []
    if search.strip():
        filters.append({"property": "Name", "title": {"contains": search.strip()}})
    for values, property_name, property_type in (
        (statuses or [], "Status", "status"),
        (note_types or [], "Type", "multi_select"),
        (authors or [], "Author", "multi_select"),
    ):
        if values:
            filters.append({
                "or": [
                    {"property": property_name, property_type: {"equals" if property_type == "status" else "contains": value}}
                    for value in values
                ]
            })
    selected_tag_ids = {value for value in (tag_ids or []) if value}
    if tag_id:
        selected_tag_ids.add(tag_id)
    if selected_tag_ids:
        tag_data = _tag_data()
        descendants = set(selected_tag_ids)
        changed = True
        while changed:
            changed = False
            for item in tag_data["items"]:
                if item.get("parent_id") in descendants and item["id"] not in descendants:
                    descendants.add(item["id"])
                    changed = True
        filters.append({
            "or": [
                {"property": "Tag", "relation": {"contains": descendant_id}}
                for descendant_id in descendants
            ]
        })
    if favorite is not None:
        filters.append({"property": "Favorite", "checkbox": {"equals": favorite}})
    filters.append({"property": "Archived", "checkbox": {"equals": archived}})
    sort_map = {
        "created_desc": ("Created time", "descending"),
        "created_asc": ("Created time", "ascending"),
        "edited_asc": ("Last edited time", "ascending"),
        "title_asc": ("Name", "ascending"),
    }
    sort_property, direction = sort_map.get(sort, ("Last edited time", "descending"))
    kwargs: Dict[str, Any] = {
        "data_source_id": _schema()["source_id"],
        "page_size": min(100, max(5, page_size)),
        "sorts": [{"property": sort_property, "direction": direction}],
    }
    if filters:
        kwargs["filter"] = filters[0] if len(filters) == 1 else {"and": filters}
    if cursor:
        kwargs["start_cursor"] = cursor
    result = notion.data_sources.query(**kwargs)
    tags = _tag_data()["by_id"]
    tag_names = {tag_id: item["name"] for tag_id, item in tags.items()}
    return {
        "items": [_serialize_note(page, tag_names) for page in result.get("results", [])],
        "has_more": bool(result.get("has_more")),
        "next_cursor": result.get("next_cursor"),
    }


def _serialize_block(block: Dict[str, Any]) -> Dict[str, Any]:
    block_type = str(block.get("type") or "unsupported")
    body = block.get(block_type, {}) if isinstance(block.get(block_type), dict) else {}
    rich_text = body.get("rich_text", [])
    source_type = str(body.get("type") or "")
    source = body.get(source_type, {}) if source_type in {"file", "external"} else {}
    icon = body.get("icon") if isinstance(body.get("icon"), dict) else {}
    icon_type = str(icon.get("type") or "")
    icon_source = icon.get(icon_type, {}) if icon_type in {"file", "external"} else {}
    result = {
        "id": str(block.get("id") or ""),
        "type": block_type,
        "text": _plain_text(rich_text),
        "caption": _plain_text(body.get("caption", [])),
        "checked": bool(body.get("checked")) if block_type == "to_do" else None,
        "language": body.get("language") if block_type == "code" else None,
        "editable": block_type in EDITABLE_BLOCK_TYPES,
        "has_children": bool(block.get("has_children")),
        "is_toggleable": bool(body.get("is_toggleable")),
        "url": body.get("url") or source.get("url"),
        "title": body.get("title") or "",
        "expression": body.get("expression") or "",
        "cells": [_plain_text(cell) for cell in body.get("cells", [])] if block_type == "table_row" else [],
        "icon": icon.get("emoji") or icon_source.get("url") or "",
    }
    if block_type == "table":
        result["table_width"] = int(body.get("table_width") or 0)
        result["has_column_header"] = bool(body.get("has_column_header"))
        result["has_row_header"] = bool(body.get("has_row_header"))
    if block_type == "link_to_page":
        result["linked_page_id"] = body.get(body.get("type"))
        result["linked_page_type"] = body.get("type")
    return result


def _collect_note_blocks(
    block_id: str,
    depth: int = 0,
    remaining: int = 300,
    parent_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    if remaining <= 0 or depth > 5:
        return []
    raw_blocks = _query_all_pages(notion.blocks.children.list, {"block_id": block_id})
    collected: List[Dict[str, Any]] = []
    for raw in raw_blocks:
        if len(collected) >= remaining:
            break
        block = _serialize_block(raw)
        block["depth"] = depth
        block["parent_id"] = parent_id
        collected.append(block)
        if raw.get("has_children"):
            children = _collect_note_blocks(
                str(raw.get("id")),
                depth + 1,
                remaining - len(collected),
                str(raw.get("id")),
            )
            collected.extend(children)
    return collected[:remaining]


def get_note_detail(page_id: str) -> Dict[str, Any]:
    page = notion.pages.retrieve(page_id=page_id)
    tags = _tag_data()["by_id"]
    note = _serialize_note(page, {tag_id: item["name"] for tag_id, item in tags.items()})
    note["blocks"] = _collect_note_blocks(page_id)
    for block in note["blocks"]:
        linked_id = block.get("linked_page_id")
        if block.get("type") != "link_to_page" or not linked_id:
            continue
        try:
            if block.get("linked_page_type") == "database_id":
                linked = notion.databases.retrieve(database_id=linked_id)
                block["title"] = _plain_text(linked.get("title", [])) or "دیتابیس مرتبط"
            else:
                linked = notion.pages.retrieve(page_id=linked_id)
                block["title"] = _title_from_page(linked)
            block["url"] = str(linked.get("url") or "")
        except Exception:
            block["title"] = "صفحه مرتبط"
    sessions: List[Dict[str, str]] = []
    for relation_id in note.get("programming_session_ids", [])[:20]:
        try:
            related = notion.pages.retrieve(page_id=relation_id)
            sessions.append({
                "id": relation_id,
                "title": _title_from_page(related),
                "url": str(related.get("url") or ""),
            })
        except Exception:
            sessions.append({"id": relation_id, "title": "Programming Session", "url": ""})
    note["programming_sessions"] = sessions
    return note


def _rich_text(value: str) -> List[Dict[str, Any]]:
    if not value:
        return []
    return [
        {"type": "text", "text": {"content": value[index:index + 2000]}}
        for index in range(0, min(len(value), 200_000), 2000)
    ]


def _markdown_blocks(markdown: str) -> List[Dict[str, Any]]:
    """Convert the editor's Markdown to useful Notion blocks without executing HTML."""
    lines = str(markdown or "").replace("\r\n", "\n").split("\n")
    blocks: List[Dict[str, Any]] = []
    paragraph: List[str] = []

    def add(block_type: str, body: Dict[str, Any], children: Optional[List[Dict[str, Any]]] = None) -> None:
        block: Dict[str, Any] = {"object": "block", "type": block_type, block_type: body}
        if children:
            block["children"] = children[:100]
        blocks.append(block)

    def flush_paragraph() -> None:
        if paragraph:
            value = "\n".join(paragraph).strip()
            if value:
                add("paragraph", {"rich_text": _rich_text(value)})
            paragraph.clear()

    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        toggle_match = re.match(r"^:::toggle-(h1|h2|h3|plain)(?:\s+(.*))?$", stripped)
        if toggle_match:
            flush_paragraph()
            depth = 1
            cursor = index + 1
            fence = ""
            while cursor < len(lines):
                candidate = lines[cursor].strip()
                fence_match = re.match(r"^(```+|~~~+)", candidate)
                if fence:
                    if candidate.startswith(fence):
                        fence = ""
                    cursor += 1
                    continue
                if fence_match:
                    fence = fence_match.group(1)[:3]
                    cursor += 1
                    continue
                if re.match(r"^:::toggle-(?:h1|h2|h3|plain)(?:\s+.*)?$", candidate):
                    depth += 1
                elif candidate == ":::":
                    depth -= 1
                    if depth == 0:
                        break
                cursor += 1
            title = (toggle_match.group(2) or "بدون عنوان").strip()
            child_markdown = "\n".join(lines[index + 1:cursor])
            children = _markdown_blocks(child_markdown) if child_markdown.strip() else []
            kind = toggle_match.group(1)
            if kind == "plain":
                add("toggle", {"rich_text": _rich_text(title)}, children)
            else:
                level = int(kind[1])
                add(f"heading_{level}", {"rich_text": _rich_text(title), "is_toggleable": True}, children)
            index = cursor
        elif stripped.startswith("```"):
            flush_paragraph()
            language = stripped[3:].strip().lower() or "plain text"
            code: List[str] = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code.append(lines[index])
                index += 1
            notion_languages = {"javascript", "typescript", "python", "bash", "c", "c#", "html", "css", "json", "yaml", "xml", "markdown", "plain text"}
            add("code", {"rich_text": _rich_text("\n".join(code)), "language": language if language in notion_languages else "plain text"})
        elif stripped.startswith("|") and index + 1 < len(lines) and re.match(r"^\|?\s*:?-{3,}", lines[index + 1].strip()):
            flush_paragraph()
            rows: List[List[str]] = []
            header = [cell.strip() for cell in stripped.strip("|").split("|")]
            rows.append(header)
            index += 2
            while index < len(lines) and lines[index].strip().startswith("|"):
                rows.append([cell.strip() for cell in lines[index].strip().strip("|").split("|")])
                index += 1
            width = max(1, len(header))
            children = []
            for row in rows:
                padded = (row + [""] * width)[:width]
                children.append({"object": "block", "type": "table_row", "table_row": {"cells": [_rich_text(cell) for cell in padded]}})
            add("table", {"table_width": width, "has_column_header": True, "has_row_header": False, "children": children})
            index -= 1
        elif stripped == "$$":
            flush_paragraph()
            expression: List[str] = []
            index += 1
            while index < len(lines) and lines[index].strip() != "$$":
                expression.append(lines[index])
                index += 1
            add("equation", {"expression": "\n".join(expression)[:1000]})
        elif re.match(r"^#{1,6}\s+", stripped):
            flush_paragraph()
            match = re.match(r"^(#{1,6})\s+(.*)$", stripped)
            level = min(3, len(match.group(1)))
            add(f"heading_{level}", {"rich_text": _rich_text(match.group(2))})
        elif re.match(r"^[-*_]{3,}$", stripped):
            flush_paragraph()
            add("divider", {})
        elif re.match(r"^[-*+]\s+\[[ xX]\]\s+", stripped):
            flush_paragraph()
            match = re.match(r"^[-*+]\s+\[([ xX])\]\s+(.*)$", stripped)
            add("to_do", {"rich_text": _rich_text(match.group(2)), "checked": match.group(1).lower() == "x"})
        elif re.match(r"^[-*+]\s+", stripped):
            flush_paragraph()
            add("bulleted_list_item", {"rich_text": _rich_text(re.sub(r"^[-*+]\s+", "", stripped))})
        elif re.match(r"^\d+[.)]\s+", stripped):
            flush_paragraph()
            add("numbered_list_item", {"rich_text": _rich_text(re.sub(r"^\d+[.)]\s+", "", stripped))})
        elif stripped.startswith("> "):
            flush_paragraph()
            add("quote", {"rich_text": _rich_text(stripped[2:])})
        elif re.match(r"^!\[[^\]]*\]\(https?://[^)]+\)$", stripped):
            flush_paragraph()
            match = re.match(r"^!\[([^\]]*)\]\((https?://[^)]+)\)$", stripped)
            add("image", {"type": "external", "external": {"url": match.group(2)}, "caption": _rich_text(match.group(1))})
        elif not stripped:
            flush_paragraph()
        else:
            paragraph.append(line)
        index += 1
    flush_paragraph()
    return blocks[:500]


def _replace_page_markdown(page_id: str, markdown: str) -> None:
    existing = _collect_note_blocks(page_id)
    for block in existing:
        if not block.get("parent_id"):
            notion.blocks.delete(block_id=block["id"])
    blocks = _markdown_blocks(markdown)
    for index in range(0, len(blocks), 100):
        notion.blocks.children.append(block_id=page_id, children=blocks[index:index + 100])


def _build_properties(payload: Dict[str, Any], partial: bool = False) -> Dict[str, Any]:
    props: Dict[str, Any] = {}
    mappings = {
        "title": ("Name", lambda value: {"title": _rich_text(str(value))}),
        "status": ("Status", lambda value: {"status": {"name": str(value)}} if value else {"status": None}),
        "types": ("Type", lambda value: {"multi_select": [{"name": str(item)} for item in value]}),
        "authors": ("Author", lambda value: {"multi_select": [{"name": str(item)} for item in value]}),
        "tag_ids": ("Tag", lambda value: {"relation": [{"id": str(item)} for item in value]}),
        "favorite": ("Favorite", lambda value: {"checkbox": bool(value)}),
        "pin": ("Pin", lambda value: {"checkbox": bool(value)}),
        "private": ("Private", lambda value: {"checkbox": bool(value)}),
        "archived": ("Archived", lambda value: {"checkbox": bool(value)}),
        "date": ("Date_", lambda value: {"date": {"start": str(value)}} if value else {"date": None}),
        "external_url": ("URL", lambda value: {"url": str(value) if value else None}),
        "more": ("More...", lambda value: {"rich_text": _rich_text(str(value))}),
    }
    for key, (property_name, builder) in mappings.items():
        if key in payload and (partial or payload.get(key) is not None):
            props[property_name] = builder(payload.get(key))
    return props


def create_note(payload: Dict[str, Any]) -> Dict[str, Any]:
    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("عنوان یادداشت نمی‌تواند خالی باشد")
    properties = _build_properties(payload)
    properties.setdefault("Name", {"title": _rich_text(title)})
    body = str(payload.get("markdown") if payload.get("markdown") is not None else payload.get("body") or "").strip()
    children = _markdown_blocks(body)
    page = notion.pages.create(
        parent={"data_source_id": _schema()["source_id"]},
        properties=properties,
        children=children[:100],
    )
    for index in range(100, len(children), 100):
        notion.blocks.children.append(block_id=str(page["id"]), children=children[index:index + 100])
    return get_note_detail(str(page["id"]))


def update_note(page_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    properties = _build_properties(payload, partial=True)
    if properties:
        notion.pages.update(page_id=page_id, properties=properties)
    if payload.get("markdown") is not None:
        _replace_page_markdown(page_id, str(payload.get("markdown") or ""))
        return get_note_detail(page_id)
    requested_blocks = payload.get("blocks") or []
    available = {
        block["id"]: block
        for block in _collect_note_blocks(page_id)
        if block.get("type") in EDITABLE_BLOCK_TYPES
    }
    for update in requested_blocks:
        block_id = str(update.get("id") or "")
        original = available.get(block_id)
        if not original:
            continue
        block_type = str(original["type"])
        body: Dict[str, Any] = {"rich_text": _rich_text(str(update.get("text") or ""))}
        if block_type == "to_do":
            body["checked"] = bool(update.get("checked"))
        if block_type == "code":
            body["language"] = original.get("language") or "plain text"
        notion.blocks.update(block_id=block_id, **{block_type: body})
    append_blocks = [str(value).strip() for value in payload.get("append_blocks", []) if str(value).strip()]
    if append_blocks:
        notion.blocks.children.append(
            block_id=page_id,
            children=[
                {"object": "block", "type": "paragraph", "paragraph": {"rich_text": _rich_text(value)}}
                for value in append_blocks
            ],
        )
    return get_note_detail(page_id)


def archive_note(page_id: str) -> None:
    notion.pages.update(page_id=page_id, archived=True)


def update_note_tag(tag_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    properties: Dict[str, Any] = {}
    if "name" in payload:
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("عنوان موضوع نمی‌تواند خالی باشد")
        properties["Name"] = {"title": _rich_text(name)}
    if "description" in payload:
        properties["Description"] = {"rich_text": _rich_text(str(payload.get("description") or ""))}
    if "parent_id" in payload:
        parent_id = str(payload.get("parent_id") or "").strip()
        properties["Parent item"] = {"relation": [{"id": parent_id}] if parent_id else []}
    for key, property_name in (("favorite", "Favorite"), ("private", "Private"), ("archived", "Archived")):
        if key in payload:
            properties[property_name] = {"checkbox": bool(payload.get(key))}
    if properties:
        notion.pages.update(page_id=tag_id, properties=properties)
    _tag_cache.update(value=None, expires=0.0)
    return _tag_data(force=True)["by_id"].get(tag_id, {})
