import http from 'http';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { Server as SocketIOServer } from 'socket.io';

import { connectDB } from './config/db.js';
import { getActiveDbProvider, getSupabaseClient } from './config/supabase.js';
import { errorHandler, notFound } from './middleware/errorMiddleware.js';
import { setSocketIO } from './services/socketService.js';
import { initTelegramBot, stopTelegramBot } from './services/telegramBotService.js';
import { verifyDriverToken } from './utils/jwt.js';

import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import driverRoutes from './routes/driverRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import deliveryRoutes from './routes/deliveryRoutes.js';
import earningsRoutes from './routes/earningsRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import telegramRoutes from './routes/telegramRoutes.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

const allowedOrigins = Array.from(
  new Set(
    [
      ...(process.env.CLIENT_URL || 'http://localhost:5173').split(','),
      process.env.WEBAPP_URL || '',
    ]
      .map((o) => {
        const clean = o.trim().replace(/\/+$/, '');
        if (!clean) return '';
        try {
          return new URL(clean).origin;
        } catch {
          return clean;
        }
      })
      .filter(Boolean)
  )
);

const allowVercelPreviews = process.env.ALLOW_VERCEL_PREVIEWS === 'true';

function isOriginAllowed(origin) {
  if (!origin) return true;
  const cleanOrigin = origin.replace(/\/+$/, '');
  if (allowedOrigins.includes(cleanOrigin)) return true;
  if (allowVercelPreviews && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(cleanOrigin)) {
    return true;
  }
  return false;
}

const corsOriginValidator = (origin, callback) => {
  if (isOriginAllowed(origin)) {
    return callback(null, true);
  }
  return callback(new Error(`CORS blocked for origin: ${origin}`));
};

const io = new SocketIOServer(server, {
  cors: {
    origin: corsOriginValidator,
    credentials: true,
  },
});

setSocketIO(io);

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Unauthorized'));
    const decoded = verifyDriverToken(token);
    socket.driverId = decoded.sub;
    return next();
  } catch {
    return next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => {
  if (socket.driverId) {
    socket.join(`driver:${socket.driverId}`);
  }
});

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin: corsOriginValidator,
    credentials: true,
  })
);
app.use(express.json({ limit: '6mb' }));
app.use(morgan('dev'));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'swiftdrop-driver-api',
    dbProvider: getActiveDbProvider(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/driver', driverRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/delivery', deliveryRoutes);
app.use('/api/earnings', earningsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/telegram', telegramRoutes);

app.use(notFound);
app.use(errorHandler);

const PORT = Number(process.env.PORT || 5000);

async function bootstrap() {
  const provider = getActiveDbProvider();
  if (provider === 'supabase') {
    getSupabaseClient();
    console.log('Database provider: Supabase (PostgreSQL + Storage)');
  } else {
    await connectDB();
    console.log('Database provider: MongoDB');
  }

  server.listen(PORT, () => {
    console.log(`SwiftDrop backend server listening on http://localhost:${PORT}`);
    initTelegramBot();
  });
}

process.on('SIGINT', () => {
  stopTelegramBot();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopTelegramBot();
  process.exit(0);
});

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
