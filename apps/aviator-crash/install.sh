#!/usr/bin/env bash
# aviator-crash install script
# This script sets up the aviator-crash application for development
set -uo pipefail

echo "=== aviator-crash Install ==="

# Install dependencies
echo "Installing frontend dependencies..."
npm install --prefix ./

# Install backend dependencies
echo "Installing backend dependencies..."
npm install --prefix ./backend/

# Setup environment
echo "Setting up environment variables..."
if [ ! -f .env ]; then
    cp .env.example .env
    echo "Created .env from .env.example"
    echo "Please edit .env with your configuration values:"
    echo "  - WSS_URL (WebSocket server URL)"
    echo "  - API_BASE_URL (API backend URL)"
    echo "  - Any other required environment variables"
else
    echo ".env already exists, skipping creation"
fi

# Run database migrations if applicable
echo "Running setup checks..."
echo "=== aviator-crash Install Complete ==="
