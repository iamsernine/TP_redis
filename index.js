
const express = require("express");
const { createClient } = require("redis");
const { MongoClient } = require("mongodb");
const { performance } = require("node:perf_hooks");

const app = express();
const PORT = 3000;

const redis = createClient({
    url: "redis://127.0.0.1:6379"
});

const mongo = new MongoClient("mongodb://127.0.0.1:27017");

redis.on("error", (err) => console.error("Redis:", err));

let products;

// Importer les produits dans MongoDB
app.get("/seed/products", async (req, res) => {
    try {
        const response = await fetch(
            "https://dummyjson.com/products?limit=0"
        );

        if (!response.ok) {
            throw new Error("Erreur DummyJSON");
        }

        const data = await response.json();

        const result = await products.bulkWrite(
            data.products.map((product) => ({
                updateOne: {
                    filter: { id: product.id },
                    update: { $setOnInsert: product },
                    upsert: true
                }
            }))
        );

        // Invalider le cache après une insertion
        if (result.upsertedCount > 0) {
            await redis.incr("products:version");
        }

        res.json({
            message: "Importation terminée",
            inserted: result.upsertedCount,
            total: await products.countDocuments()
        });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Middleware Redis
app.use(async (req, res, next) => {
    if (
        req.method !== "GET" ||
        !req.originalUrl.startsWith("/products")
    ) {
        return next();
    }

    req.startTime = performance.now();

    try {
        const version = await redis.get("products:version") || "0";

        req.cacheKey = `cache:${version}:${req.originalUrl}`;

        const cachedData = await redis.get(req.cacheKey);

        if (cachedData !== null) {
            return res.json({
                ...JSON.parse(cachedData),
                cache: "HIT",
                duration: `${(performance.now() - req.startTime).toFixed(2)} ms`
            });
        }

        next();

    } catch (error) {
        next(error);
    }
});

// Récupérer les produits depuis MongoDB
app.get("/products", async (req, res) => {
    try {
        const limit = Number(req.query.limit ?? 10);
        const skip = Number(req.query.skip ?? 0);

        if (
            !Number.isSafeInteger(limit) ||
            !Number.isSafeInteger(skip) ||
            limit < 0 ||
            skip < 0
        ) {
            return res.status(400).json({
                error: "limit et skip doivent être des entiers positifs ou nuls"
            });
        }

        const data = await products
            .find({}, { projection: { _id: 0 } })
            .sort({ id: 1 })
            .skip(skip)
            .limit(limit)
            .toArray();

        const result = {
            products: data,
            total: await products.countDocuments(),
            limit,
            skip
        };

        await redis.set(
            req.cacheKey,
            JSON.stringify(result),
            { EX: 60 }
        );

        res.json({
            ...result,
            cache: "MISS",
            duration: `${(performance.now() - req.startTime).toFixed(2)} ms`
        });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Gestion des erreurs
app.use((err, req, res, next) => {
    res.status(500).json({ error: err.message });
});

// Connexion et démarrage du serveur
async function start() {
    await mongo.connect();
    console.log("MongoDB connected");

    products = mongo.db("shop").collection("products");

    await products.createIndex({ id: 1 }, { unique: true });

    await redis.connect();
    console.log("Redis connected");

    app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
    });
}

start().catch(console.error);
