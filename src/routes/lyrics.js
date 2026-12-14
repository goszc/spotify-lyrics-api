import express from 'express';
import { createLyricsController } from '../controllers/lyricsController.js';

export function createLyricsRouter({ lyricsService }) {
  const router = express.Router();
  const controller = createLyricsController({ lyricsService });

  router.get('/', controller.getLyrics);
  router.get('/:trackId', controller.getLyricsByTrackId);

  return router;
}
