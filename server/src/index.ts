import express from 'express';
import cors from 'cors';
import articleRoutes from './routes/articleRoutes'; // Import article routes
import eventRoutes from './routes/eventRoutes'; // Import event routes
import userRoutes from './routes/userRoutes'; // Import user routes
import flipperRoutes from './routes/flipperRoutes'; // Import flipper routes
import interviewRoutes from './routes/interviewRoutes'; // Import interview routes
import firstPersonRoutes from './routes/firstPersonRoutes'; // Import "от первого лица" routes
import authorRoutes from './routes/authorRoutes';
import addressRoutes from './routes/addressRoutes';
import guideRoutes from './routes/guideRoutes';
import visualStoryRoutes from './routes/visualStoryRoutes';
import newsRoutes from './routes/newsRoutes';
import editorialPlacementsRoutes from './routes/editorialPlacementsRoutes';
import contentCollectionsRoutes from './routes/contentCollectionsRoutes';
import photoOfTheDayRoutes from './routes/photoOfTheDayRoutes';
import publicRoutes from './routes/publicRoutes';
import authRoutes from './routes/authRoutes';
import dashboardRoutes from './routes/dashboardRoutes';

const app = express();
const port = process.env.PORT || 3000;

// trust proxy = 1 assumes exactly ONE trusted proxy in front of Express: the
// browser calls this API directly at *.run.app, and Cloud Run's front end is
// expected to append the caller's address as the last X-Forwarded-For entry.
// Express then takes req.ip from that last entry, not from the leftmost one a
// client can write itself (`true` would do that and let anyone dodge the
// per-IP rate limit on the donation routes).
// NOT YET CONFIRMED on the deployed service. To confirm: send six requests to
// POST /stripe/donations/payment-intent with {"amount":0} (400, no Stripe call),
// each with a different fake X-Forwarded-For; the 6th must get 429.
// A load balancer or a Firebase Hosting rewrite in front of the API would add
// a hop and change this number.
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Browser origins allowed to call this API. Non-browser callers (Astro SSR,
// curl, Stripe webhooks) send no Origin header and are always allowed.
const allowedOrigins = new Set(
  [
    'https://maagfrance.fr',
    'https://www.maagfrance.fr',
    'https://maag-60419.web.app',
    'https://maag-60419.firebaseapp.com',
    'https://maag-frontend-953634001415.europe-west9.run.app',
    process.env.FRONTEND_URL,
    'http://localhost:4321',
    'http://localhost:4322',
    'http://localhost:8080',
    'http://localhost:3000',
  ].filter((o): o is string => Boolean(o)),
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      // Unknown browser origin: no CORS headers, browser blocks the response.
      return callback(null, false);
    },
  }),
);
// Middleware для Stripe webhook, чтобы получить raw body
app.use('/stripe/webhook', express.raw({ type: 'application/json' }));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/api', (req, res) => {
  res.send('Hello from the MAAG API!');
});

// Use the article routes
app.use('/api/articles', articleRoutes);

// Use the news routes
app.use('/api/news', newsRoutes);

// Use the event routes
app.use('/api/events', eventRoutes);

// Use the user routes
import stripeRoutes from './routes/stripeRoutes';

app.use('/api/users', userRoutes);
app.use('/stripe', stripeRoutes);

// Use the flipper routes
app.use('/api/flippers', flipperRoutes);

// Use the interview routes
app.use('/api/interviews', interviewRoutes);

// Use the "от первого лица" routes
app.use('/api/first-person', firstPersonRoutes);

// Use the authors routes
app.use('/api/authors', authorRoutes);

// Use the addresses routes
app.use('/api/addresses', addressRoutes);

// Use the guide routes
app.use('/api/guides', guideRoutes);

// Use the visual story routes
app.use('/api/visual-stories', visualStoryRoutes);

// Use the editorial placements routes
app.use('/api/editorial-placements', editorialPlacementsRoutes);

// Use the content collections routes
app.use('/api/content-collections', contentCollectionsRoutes);

// Use the photo of the day routes
app.use('/api/photos-of-the-day', photoOfTheDayRoutes);

// Use public read-model routes
app.use('/api/public', publicRoutes);

// Session-cookie auth bridge, used by the Astro server to gate pages
app.use('/api/auth', authRoutes);

// Aggregated read model for the dashboard home
app.use('/api/dashboard', dashboardRoutes);

app.listen(Number(port), '0.0.0.0', () => {
  console.log(`[server]: Server is running at http://localhost:${port}`);
});
