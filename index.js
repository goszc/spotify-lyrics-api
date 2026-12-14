import dotenv from 'dotenv';
import { loadConfig } from './src/config.js';
import { createLogger } from './src/lib/logger.js';
import { createServices } from './src/bootstrap.js';

dotenv.config({ quiet: true });

const config = loadConfig(process.env);
const logger = createLogger({ level: config.logLevel, format: config.logFormat });
const { app } = createServices({ config, logger });

// Serverless entrypoint (Vercel) - long-running servers use src/server.js
export default app;
