import process from "node:process";

import { CONSUMER_REPOSITORIES } from "./lockstep-constants.mjs";

process.stdout.write(`repositories=${CONSUMER_REPOSITORIES.join(",")}\n`);
