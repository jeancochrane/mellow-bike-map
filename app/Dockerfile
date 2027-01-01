FROM python:3.14-slim

COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /uvx /bin/

# Install system dependencies, including Node.js from the NodeSource PPA
# (see: https://github.com/nodesource/distributions/blob/master/README.md)
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && \
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && \
    apt-get install -y --no-install-recommends nodejs gdal-bin make && \
    rm -rf /var/lib/apt/lists/*

# Install the virtualenv outside of /app, since docker-compose mounts the
# repo over /app in development
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    PATH="/opt/venv/bin:$PATH"

WORKDIR /app/app

# Install Python requirements
COPY ./pyproject.toml ./uv.lock ./
RUN uv sync --locked

# Install Node requirements
COPY ./package.json ./package-lock.json ./
COPY ./patches ./patches
RUN npm install

# Copy all source code
COPY . .

# Bundle frontend code
RUN npm run build

# Add a bogus env var for the Django secret key in order to allow us to run
# the 'collectstatic' management command
# Build static files into the container
RUN DJANGO_SECRET_KEY='foobar' ENVIRONMENT='dev' python manage.py collectstatic --noinput
