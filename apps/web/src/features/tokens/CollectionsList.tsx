import {
  createCollection,
  deleteCollection,
  duplicateCollection,
  renameCollection,
} from "@virta/tokens";
import { useRef, useState, type KeyboardEvent } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Input, Menu, Row, RowHover, RowLabel, RowMeta } from "../../ui";
import { useEditor } from "./editor-context";
import type { Collection, CollectionId } from "@virta/schema";

type Props = {
  collections: readonly Collection[];
  /** Collections of linked libraries (M5-14), listed apart and read-only. */
  linked?: readonly { collection: Collection; library: string }[];
  selectedId: CollectionId | undefined;
  onSelect: (id: CollectionId) => void;
};

type Editing = CollectionId | "new" | null;

function NameInput({
  initial,
  label,
  onCommit,
}: {
  initial: string;
  label: string;
  onCommit: (name: string | null) => void;
}) {
  // Enter and Escape unmount the field, and the blur that may follow must not commit again.
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onCommit(value);
  };
  return (
    <Input
      size="sm"
      aria-label={label}
      defaultValue={initial}
      autoFocus
      onFocus={(event) => {
        event.currentTarget.select();
      }}
      onBlur={(event) => {
        finish(event.target.value);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(null);
      }}
    />
  );
}

/**
 * Collections of the project: select, create, rename, duplicate and delete; then those of linked
 * libraries, which only open (read-only).
 */
export function CollectionsList({ collections, linked = [], selectedId, onSelect }: Props) {
  const t = useT("tokens");
  const { project, readOnly, run, tokens } = useEditor();
  const [editing, setEditing] = useState<Editing>(null);

  const remove = (collection: Collection, force: boolean) => {
    run(
      () => {
        deleteCollection(project, collection.id, "user", { force });
      },
      {
        onDependents: () => ({
          name: collection.name,
          force: () => {
            remove(collection, true);
          },
        }),
      },
    );
  };

  const commit = (id: Editing, name: string | null) => {
    setEditing(null);
    if (name === null || id === null) return;
    const clean = name.trim();
    if (id === "new") {
      if (clean === "") return;
      run(() => {
        const created = createCollection(project, { name: clean }, "user");
        onSelect(created.collectionId);
      });
      return;
    }
    const current = tokens.collections[id];
    if (clean === "" || clean === current?.name) return;
    run(() => {
      renameCollection(project, id, clean, "user");
    });
  };

  return (
    <aside className="tk-cols" aria-label={t("collections.title")}>
      <div className="v-menu__label">{t("collections.title")}</div>
      <ul className="tk-cols__list">
        {collections.map((collection) => (
          <li key={collection.id}>
            {editing === collection.id ? (
              <div className="tk-cols__edit">
                <NameInput
                  initial={collection.name}
                  label={t("collections.rename")}
                  onCommit={(name) => {
                    commit(collection.id, name);
                  }}
                />
              </div>
            ) : (
              <Row icon="variable" active={collection.id === selectedId} className="tk-cols__row">
                <button
                  type="button"
                  className="tk-cols__pick"
                  aria-current={collection.id === selectedId ? "true" : undefined}
                  onClick={() => {
                    onSelect(collection.id);
                  }}
                >
                  <RowLabel>{collection.name}</RowLabel>
                  <RowMeta>{Object.keys(collection.variables).length}</RowMeta>
                </button>
                {readOnly ? null : (
                  <RowHover>
                    <Menu
                      aria-label={t("collections.actions", { name: collection.name })}
                      placement="bottom-end"
                      trigger={
                        <Button
                          icon
                          variant="ghost"
                          size="sm"
                          aria-label={t("collections.actions", { name: collection.name })}
                        >
                          <Icon name="more" />
                        </Button>
                      }
                      items={[
                        {
                          label: t("collections.rename"),
                          icon: "type",
                          onSelect: () => {
                            setEditing(collection.id);
                          },
                        },
                        {
                          label: t("collections.duplicate"),
                          icon: "duplicate",
                          onSelect: () => {
                            run(() => {
                              const copy = duplicateCollection(project, collection.id, "user");
                              onSelect(copy);
                            });
                          },
                        },
                        { separator: true },
                        {
                          label: t("collections.delete"),
                          icon: "trash",
                          danger: true,
                          onSelect: () => {
                            remove(collection, false);
                          },
                        },
                      ]}
                    />
                  </RowHover>
                )}
              </Row>
            )}
          </li>
        ))}
        {editing === "new" ? (
          <li className="tk-cols__edit">
            <NameInput
              initial=""
              label={t("collections.newName")}
              onCommit={(name) => {
                commit("new", name);
              }}
            />
          </li>
        ) : null}
      </ul>
      {readOnly ? null : (
        <Row
          as="button"
          icon="plus"
          className="tk-newcol"
          onClick={() => {
            setEditing("new");
          }}
        >
          <RowLabel>{t("collections.new")}</RowLabel>
        </Row>
      )}
      {linked.length > 0 ? (
        <>
          <div className="v-menu__label">{t("library.title")}</div>
          <ul className="tk-cols__list" aria-label={t("library.title")}>
            {linked.map(({ collection, library }) => (
              <li key={collection.id}>
                <Row icon="library" active={collection.id === selectedId} className="tk-cols__row">
                  <button
                    type="button"
                    className="tk-cols__pick"
                    aria-current={collection.id === selectedId ? "true" : undefined}
                    title={library}
                    onClick={() => {
                      onSelect(collection.id);
                    }}
                  >
                    <RowLabel>{collection.name}</RowLabel>
                    <RowMeta>{Object.keys(collection.variables).length}</RowMeta>
                  </button>
                </Row>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="tk-note">
        <Icon name="info" size="sm" />
        <span>{t("note")}</span>
      </p>
    </aside>
  );
}
