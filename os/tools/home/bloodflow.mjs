import { cli } from '../bloodflow/src/cli.mjs';
import { personal } from './policy.mjs';
import { database } from './paths.mjs';

process.env.BLOODFLOW_HOME = database;
await cli(personal);
