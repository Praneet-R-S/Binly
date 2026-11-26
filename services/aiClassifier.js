const axios = require('axios');
const config = require('../config/config');

const MAX_IN_FLIGHT = parseInt(process.env.ML_MAX_CONCURRENCY) || 4;

class AIClassifier {
    constructor() { this.inFlight = 0; }

    async classifyWaste(imageData) {
        if (this.inFlight >= MAX_IN_FLIGHT) {
            const err = new Error('Classifier busy, try again in a few seconds');
            err.status = 503;
            throw err;
        }
        this.inFlight++;
        try {
            return await this._classify(imageData);
        } finally {
            this.inFlight--;
        }
    }

    async _classify(imageData) {
        let response;
        try {
            response = await axios.post(`${config.mlService.url}/classify`, { image: imageData }, {
                timeout: 30000,
                headers: process.env.ML_API_KEY ? { 'X-API-Key': process.env.ML_API_KEY } : {}
            });
        } catch (error) {
            if (error.response) {
                const err = new Error(error.response.data?.error || 'Classification failed');
                err.status = error.response.status;
                throw err;
            }
            const err = new Error('ML service unavailable. Start it with: python ml-service/app.py');
            err.status = 503;
            throw err;
        }
        const d = response.data;
        return {
            category: d.category,
            subcategory: d.subcategory,
            confidence: d.confidence,
            disposalInstructions: d.disposal_instructions || [],
            compostingTip: d.composting_tip || null,
            hazardWarning: d.hazard_warning || null,
            categoryScores: d.category_scores || {},
            detectedObjects: d.detected_objects || [],
            modelVersion: d.model_version
        };
    }
}

module.exports = new AIClassifier();
