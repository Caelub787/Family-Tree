// Lists for the place picker. See services/places.js.
import { Router } from 'express';
import { requireView } from '../auth.js';
import { listCountries, listRegions, listCounties, searchTowns, parsePlace } from '../services/places.js';

const router = Router();
const str = (v, max = 100) => String(v ?? '').trim().slice(0, max);

// The lists never change while the server runs, so browsers can keep them.
const cache = (res) => res.set('Cache-Control', 'private, max-age=86400');

router.get('/places/countries', requireView, (_req, res) => {
  cache(res);
  res.json(listCountries());
});

router.get('/places/regions', requireView, (req, res) => {
  cache(res);
  res.json({ regions: listRegions(str(req.query.country, 3)) });
});

router.get('/places/counties', requireView, (req, res) => {
  cache(res);
  res.json({ counties: listCounties(str(req.query.country, 3), str(req.query.region, 10)) });
});

router.get('/places/towns', requireView, (req, res) => {
  res.json({
    towns: searchTowns({
      q: str(req.query.q),
      country: str(req.query.country, 3),
      region: str(req.query.region, 10),
      county: str(req.query.county, 20),
    }),
  });
});

router.get('/places/parse', requireView, (req, res) => {
  res.json({ parts: parsePlace(str(req.query.text, 600)) });
});

export default router;
