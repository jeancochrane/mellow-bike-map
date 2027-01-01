# Mellow Bike Map

🚲 Web app and routing API for finding safe, chill bike routes. Like Google Maps if it took you through cozy side streets.

![Example image of the web app](app/mbm/static/images/social.png)

## Developing

Development requires Docker and Docker Compose.

Build containers:

```bash
docker compose build
```

Run migrations:

```bash
docker compose run --rm app ./manage.py migrate
```

Start the database service:

```bash
docker compose up -d postgres
```

Import the data (note that the full data import can take quite a bit of memory,
so make sure to adjust your Docker preferences to allow Docker at least 6GB of
RAM):

```bash
docker compose exec -w /app postgres make db/import/chicago.table
docker compose run --rm -w /app app make db/import/mellowroute.fixture
```

Start the app service:

```bash
docker compose up --no-deps app
```

The app will be available on http://localhost:8000.

If you're modifying the frontend at all you'll want to run our bundler. To do that on your host machine, first [install nodejs](https://nodejs.org/en/download).

Then (in a separate terminal) make sure you're in the `app` directory, install the dependencies, and start the bundler in watch mode:

```bash
cd app
npm install
npm run dev
```

If you'd prefer to run the bundler in docker, you can do so inside the app container.

```bash
docker compose exec app bash -c "npm install && npm run dev"
```


### Testing

To run backend tests:

```bash
docker compose run --rm app sh -c "python -m pytest /app/tests"
```

To run frontend tests:

```bash
docker compose run --rm app sh -c "npm test"
```

### Managing dependencies

Python dependencies are managed with [uv](https://docs.astral.sh/uv/) and
declared in `app/pyproject.toml`, with exact versions pinned in `app/uv.lock`.
To add or upgrade a dependency on your host machine, first [install
uv](https://docs.astral.sh/uv/getting-started/installation/). Then run uv in the
`app` directory and rebuild the image:

```bash
cd app
uv add <package>          # add a new dependency
uv lock --upgrade-package <package>  # upgrade an existing dependency
docker compose build
```

If you'd prefer to run uv in docker, you can do so inside the app container.
Run it as your own user so that the updated `pyproject.toml` and `uv.lock`
files aren't owned by root, and skip syncing since the container's environment
gets rebuilt with the image:

```bash
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" -e UV_CACHE_DIR=/tmp/uv-cache app uv add --no-sync <package>
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" -e UV_CACHE_DIR=/tmp/uv-cache app uv lock --upgrade-package <package>
docker compose build
```

Node modules are stored in a named Docker volume, so if the frontend dependencies
change and your container has stale modules, remove the volume and rebuild:

```bash
docker compose down
docker volume rm mellow-bike-map_mellow-bike-map-node-modules
docker compose build
```

## Mapping

To begin mapping, make sure you've created an admin user with
`docker compose run --rm app ./manage.py createsuperuser` and log in to the
mapping dashboard at http://localhost:8000/neighborhoods.

On this page, you'll see a map of neighborhoods along with the routes that have
already been mapped above a table with links to edit those neighborhoods.

### Adding neighborhoods

If you're mapping for this project, there are most likely already a set of
neighborhoods available for you to choose from at http://localhost:8000/neighborhoods,
in which case you can skip to [Adding routes](#adding-routes).

However, if you need to add a new neighborhood, you can do so by selecting the
"Create new neighborhood" button at the top-right corner of the page and
defining a name, slug, and a bounding box for the new neighborhood.

To edit the name, slug, or bounding box for an existing neighborhood, choose the
"Edit neighborhood" link next to the neighborhood's name in the table. Editing
a neighborhood's bounding box is particularly important because it will change
the filter for the underlying streets that are available when you edit routes,
streets, or paths for that neighborhood.

### Adding routes

On http://localhost:8000/neighborhoods, Find a neighborhood to map and choose one of the
following options:

* **Edit routes**: Add official bike routes in this neighborhood (non-mellow streets).
* **Edit streets**: Add mellow streets in this neighborhood.
* **Edit paths**: Add protected off-street bike routes to this neighborhood.

### Exporting routes

To export a set of mapped routes and submit it in a pull request, use the Django
`dumpdata` command to output the data to a fixture file using the name of the
region you've mapped. For example, use this command to export the North Side:

```bash
docker compose run --rm app ./manage.py dumpdata mbm.mellowroute -o mbm/fixtures/north-side.json
```

Then add this fixture file to version control and commit it:

```bash
git add mbm/fixtures/north-side.json
git commit
```
