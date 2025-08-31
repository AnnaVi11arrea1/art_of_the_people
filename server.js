// AI Gallery Backend API Server
// Run with: node server.js

const express = require('express');
const multer = require('multer');
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
});
app.use('/api/', limiter);

// Static files (serve uploaded images)
app.use('/uploads', express.static('uploads'));
app.use(express.static('public')); // Serve your HTML file

// Create uploads directory if it doesn't exist
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

// Database connection
const pool = new Pool({
  user: process.env.DB_USER || 'your_username',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'ai_gallery',
  password: process.env.DB_PASSWORD || 'your_password',
  port: process.env.DB_PORT || 5432,
});

// Test database connection
pool.connect((err, client, release) => {
  if (err) {
    console.error('Error connecting to database:', err);
  } else {
    console.log('✅ Database connected successfully');
    release();
  }
});

// Multer configuration for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}_${Math.round(Math.random() * 1E9)}.png`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files allowed!'), false);
    }
  }
});

// API Key authentication middleware
const authenticateAPI = (req, res, next) => {
  const apiKey = req.headers.authorization?.replace('Bearer ', '');
  const validApiKey = process.env.API_KEY || 'your-secret-api-key-change-this';

  if (apiKey !== validApiKey) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
};

// =============================================================================
// API ROUTES FOR N8N WORKFLOW
// =============================================================================

// GET /api/quotes - Get random quote for n8n workflow
app.get('/api/quotes', authenticateAPI, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT quote_text, author FROM quotes ORDER BY RANDOM() LIMIT 1'
    );

    if (result.rows.length === 0) {
      // Fallback quotes if database is empty
      const fallbackQuotes = [
        { quote_text: 'Creativity is intelligence having fun.', author: 'Einstein' },
        { quote_text: 'The future belongs to those who believe in the beauty of their dreams.', author: 'Eleanor Roosevelt' },
        { quote_text: 'Innovation distinguishes between a leader and a follower.', author: 'Steve Jobs' }
      ];
      const randomQuote = fallbackQuotes[Math.floor(Math.random() * fallbackQuotes.length)];
      return res.json(randomQuote);
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching quote:', error);
    res.status(500).json({ error: 'Failed to fetch quote' });
  }
});

// POST /api/posts - Create new post (from n8n workflow)
app.post('/api/posts', authenticateAPI, async (req, res) => {
  try {
    const { title, description, metadata, status = 'published' } = req.body;

    if (!title || !description || !metadata) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const postId = `post_${Date.now()}`;

    // Insert into database
    await pool.query(`
      INSERT INTO generated_posts 
      (post_id, title, description, youtube_source, twitter_source, ai_prompt, 
       quote_text, quote_author, created_at, status, metadata) 
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10)
    `, [
      postId, title, description,
      metadata.youtubeSource, metadata.twitterSource, metadata.aiPrompt,
      metadata.quote, metadata.author, status, JSON.stringify(metadata)
    ]);

    res.json({
      success: true,
      postId: postId,
      message: 'Post created successfully'
    });

  } catch (error) {
    console.error('Error creating post:', error);
    res.status(500).json({ error: 'Failed to create post' });
  }
});

// POST /api/upload - Upload generated image (from n8n workflow) 
app.post('/api/upload', authenticateAPI, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const { postId } = req.body;
    const filename = req.file.filename;
    const imageUrl = `/uploads/${filename}`;

    // Update post with image filename
    if (postId) {
      await pool.query(
        'UPDATE generated_posts SET image_filename = $1, image_url = $2 WHERE post_id = $3',
        [filename, imageUrl, postId]
      );
    }

    res.json({
      success: true,
      filename: filename,
      url: imageUrl,
      message: 'Image uploaded successfully'
    });

  } catch (error) {
    console.error('Error uploading image:', error);
    res.status(500).json({ error: 'Failed to upload image' });
  }
});

// =============================================================================
// API ROUTES FOR FRONTEND WEBSITE
// =============================================================================

// GET /api/posts - Get all posts for website display
app.get('/api/posts', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT post_id, title, description, image_filename, image_url, 
             youtube_source, twitter_source, ai_prompt, quote_text, 
             quote_author, created_at, metadata
      FROM generated_posts 
      WHERE status = 'published'
      ORDER BY created_at DESC
      LIMIT 50
    `);

    const posts = result.rows.map(row => ({
      id: row.post_id,
      title: row.title,
      description: row.description,
      imageFilename: row.image_filename,
      imageUrl: row.image_url,
      metadata: {
        youtubeSource: row.youtube_source,
        twitterSource: row.twitter_source,
        aiPrompt: row.ai_prompt,
        quote: row.quote_text,
        author: row.quote_author,
        createdAt: row.created_at,
        tags: JSON.parse(row.metadata || '{}').tags || ['ai-generated']
      }
    }));

    res.json(posts);
  } catch (error) {
    console.error('Error fetching posts:', error);
    res.status(500).json({ error: 'Failed to fetch posts' });
  }
});

// GET /api/stats - Get statistics for dashboard
app.get('/api/stats', async (req, res) => {
  try {
    const totalResult = await pool.query(
      'SELECT COUNT(*) as total FROM generated_posts WHERE status = $1',
      ['published']
    );

    const todayResult = await pool.query(
      'SELECT COUNT(*) as today FROM generated_posts WHERE DATE(created_at) = CURRENT_DATE AND status = $1',
      ['published']
    );

    const sourcesResult = await pool.query(
      'SELECT COUNT(*) * 2 as sources FROM generated_posts WHERE status = $1',
      ['published']
    );

    res.json({
      totalPosts: parseInt(totalResult.rows[0].total),
      todayPosts: parseInt(todayResult.rows[0].today),
      totalSources: parseInt(sourcesResult.rows[0].sources)
    });
  } catch (error) {
    console.error('Error fetching stats:', error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// DELETE /api/posts/:id - Delete a post
app.delete('/api/posts/:id', authenticateAPI, async (req, res) => {
  try {
    const { id } = req.params;

    // Get image filename before deleting
    const postResult = await pool.query(
      'SELECT image_filename FROM generated_posts WHERE post_id = $1',
      [id]
    );

    if (postResult.rows.length > 0) {
      const imageFilename = postResult.rows[0].image_filename;

      // Delete from database
      await pool.query('DELETE FROM generated_posts WHERE post_id = $1', [id]);

      // Delete image file
      if (imageFilename) {
        const imagePath = path.join(__dirname, 'uploads', imageFilename);
        if (fs.existsSync(imagePath)) {
          fs.unlinkSync(imagePath);
        }
      }

      res.json({ success: true, message: 'Post deleted successfully' });
    } else {
      res.status(404).json({ error: 'Post not found' });
    }
  } catch (error) {
    console.error('Error deleting post:', error);
    res.status(500).json({ error: 'Failed to delete post' });
  }
});

// =============================================================================
// DATABASE SETUP ROUTES (for initial setup)
// =============================================================================

// POST /api/setup - Initialize database tables
app.post('/api/setup', authenticateAPI, async (req, res) => {
  try {
    // Create quotes table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quotes (
        id SERIAL PRIMARY KEY,
        quote_text TEXT NOT NULL,
        author VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Create generated_posts table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS generated_posts (
        id SERIAL PRIMARY KEY,
        post_id VARCHAR(255) UNIQUE NOT NULL,
        title VARCHAR(500),
        description TEXT,
        image_filename VARCHAR(255),
        image_url VARCHAR(500),
        youtube_source TEXT,
        twitter_source TEXT,
        ai_prompt TEXT,
        quote_text TEXT,
        quote_author VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW(),
        status VARCHAR(50) DEFAULT 'published',
        metadata JSONB
      )
    `);

    // Insert sample quotes if table is empty
    const quoteCount = await pool.query('SELECT COUNT(*) FROM quotes');
    if (parseInt(quoteCount.rows[0].count) === 0) {
      const sampleQuotes = [
        ['Creativity is intelligence having fun.', 'Einstein'],
        ['The future belongs to those who believe in the beauty of their dreams.', 'Eleanor Roosevelt'],
        ['Innovation distinguishes between a leader and a follower.', 'Steve Jobs'],
        ['Art is not what you see, but what you make others see.', 'Edgar Degas'],
        ['Every artist was first an amateur.', 'Ralph Waldo Emerson'],
        ['Imagination is more important than knowledge.', 'Einstein'],
        ['The way to get started is to quit talking and begin doing.', 'Walt Disney'],
        ['Life is what happens to you while you are busy making other plans.', 'John Lennon']
      ];

      for (const [quote, author] of sampleQuotes) {
        await pool.query(
          'INSERT INTO quotes (quote_text, author) VALUES ($1, $2)',
          [quote, author]
        );
      }
    }

    res.json({
      success: true,
      message: 'Database setup completed successfully'
    });

  } catch (error) {
    console.error('Error setting up database:', error);
    res.status(500).json({ error: 'Failed to setup database' });
  }
});

// =============================================================================
// UTILITY ROUTES
// =============================================================================

// GET /api/health - Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// POST /api/quotes - Add new quote
app.post('/api/quotes', authenticateAPI, async (req, res) => {
  try {
    const { quote_text, author } = req.body;

    if (!quote_text) {
      return res.status(400).json({ error: 'Quote text is required' });
    }

    const result = await pool.query(
      'INSERT INTO quotes (quote_text, author) VALUES ($1, $2) RETURNING *',
      [quote_text, author || 'Unknown']
    );

    res.json({
      success: true,
      quote: result.rows[0],
      message: 'Quote added successfully'
    });

  } catch (error) {
    console.error('Error adding quote:', error);
    res.status(500).json({ error: 'Failed to add quote' });
  }
});

// GET /api/quotes/all - Get all quotes (for management)
app.get('/api/quotes/all', authenticateAPI, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM quotes ORDER BY created_at DESC'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching all quotes:', error);
    res.status(500).json({ error: 'Failed to fetch quotes' });
  }
});

// =============================================================================
// ERROR HANDLING
// =============================================================================

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Error handler
app.use((error, req, res, next) => {
  console.error('Server error:', error);

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File too large' });
    }
  }

  res.status(500).json({ error: 'Internal server error' });
});

// =============================================================================
// SERVER STARTUP
// =============================================================================

app.listen(PORT, () => {
  console.log(`
🚀 AI Gallery API Server Started!
📍 Server running on http://localhost:${PORT}
📊 API endpoints available at http://localhost:${PORT}/api/
🖼️  Uploads available at http://localhost:${PORT}/uploads/
🏥 Health check: http://localhost:${PORT}/api/health

📋 Available Endpoints:
   POST /api/posts          (Create post from n8n)
   POST /api/upload         (Upload image from n8n)  
   GET  /api/posts          (Get all posts)
   GET  /api/quotes         (Get random quote)
   GET  /api/stats          (Get statistics)
   POST /api/quotes         (Add new quote)
   POST /api/setup          (Initialize database)

🔑 Remember to set your environment variables:
   DB_USER, DB_PASSWORD, DB_HOST, DB_NAME, API_KEY
  `);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 Shutting down server...');
  pool.end(() => {
    console.log('✅ Database connections closed');
    process.exit(0);
  });
});