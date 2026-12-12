import { Inject, Injectable } from "@nestjs/common";
import { PublishedLibraries } from "@virta/schema/library-content";
import { DB } from "../db/db.module";
import type { Db } from "@virta/schema/db";

export {
  type LinkRow,
  type VersionComponent,
  type VersionContent,
  versionComponentDto,
} from "@virta/schema/library-content";

@Injectable()
export class LibraryContentService extends PublishedLibraries {
  constructor(@Inject(DB) db: Db) {
    super(db);
  }
}
