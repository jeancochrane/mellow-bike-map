#!/bin/bash
set -euxo pipefail

# Make sure the deployment group specific variables are available to this
# script.
source /home/mbm/mellow-bike-map/configs/$DEPLOYMENT_GROUP_NAME-config.conf

# Set some useful variables
DEPLOYMENT_NAME="$APP_NAME-$DEPLOYMENT_ID"
PROJECT_DIR="/home/mbm/$DEPLOYMENT_NAME"
VENV_DIR="/home/mbm/.virtualenvs/$DEPLOYMENT_NAME"

# Move the contents of the folder that CodeDeploy used to "Install" the app to
# the deployment specific folder
mv /home/mbm/mellow-bike-map $PROJECT_DIR

# Install a pinned version of uv for the mbm user. uv installs the Python
# version that the project requires, so we don't depend on the system Python
UV_VERSION=0.13.12
UV=/home/mbm/.local/bin/uv
if [[ "$(sudo -H -u mbm $UV --version 2>/dev/null)" != "uv $UV_VERSION"* ]]; then
    sudo -H -u mbm bash -c "curl -LsSf https://astral.sh/uv/$UV_VERSION/install.sh | env UV_NO_MODIFY_PATH=1 sh"
fi

chown -R mbm.www-data $PROJECT_DIR

# Create a deployment specific virtual environment and install the locked
# project requirements into it
sudo -H -u mbm env UV_PROJECT_ENVIRONMENT=$VENV_DIR $UV sync --locked --no-dev --project $PROJECT_DIR/app

chown -R mbm.www-data $VENV_DIR

# Install Node.js using nvm.
# We use node to download js packages from the registry and to compile our frontend.
# Node doesn't recommend installing via apt, and instead recommends nvm on https://nodejs.org/en/download
pushd "$PROJECT_DIR/app"
sudo -H -E -u mbm bash <<'EOF'
# Download and install nvm. nvm is a shell function that isn't loaded in this
# non-interactive shell, so check for its install script instead
export NVM_DIR="$HOME/.nvm"
if [ -s "$NVM_DIR/nvm.sh" ]; then
    echo "nvm already installed"
else
    echo "Installing nvm"
    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.4/install.sh | bash
fi
# in lieu of restarting the shell
\. "$NVM_DIR/nvm.sh"

# Download and install Node.js:
nvm install 24

# Install and bundle js packages
npm install
npm run build
EOF
popd

# OPTIONAL If you're using PostgreSQL, check to see if the database that you
# need is present and, if not, create it setting the mbm user as it's
# owner.
psql -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'mbm'" | grep -q 1 || createdb -U postgres -O mbm mbm

# OPTIONAL Create any extensions within your database that your project needs.
psql -U postgres -d mbm -f $PROJECT_DIR/db/create-extensions.sql

# Write out the deployment ID to a Python module that can get imported by the
# app. This needs to happen before the app starts up, including any management
# commands, since the settings file expects it to exist in the prod environment
echo "DEPLOYMENT_ID='$DEPLOYMENT_ID'" > $PROJECT_DIR/app/mbm/deployment.py

# OPTIONAL Run migrations and other management commands that should be run with
# every deployment
export DJANGO_SECRET_KEY=temporarykey DATABASE_URL=postgres:///mbm DJANGO_DEBUG=False
sudo -H -E -u mbm $VENV_DIR/bin/python $PROJECT_DIR/app/manage.py migrate
sudo -H -E -u mbm $VENV_DIR/bin/python $PROJECT_DIR/app/manage.py createcachetable
sudo -H -E -u mbm $VENV_DIR/bin/python $PROJECT_DIR/app/manage.py clear_cache 
sudo -H -E -u mbm $VENV_DIR/bin/python $PROJECT_DIR/app/manage.py collectstatic --no-input
unset DJANGO_SECRET_KEY

# Echo a simple nginx configuration into the correct place, and tell
# certbot to request a cert if one does not already exist.
# Wondering about the DOMAIN variable? It becomes available by source-ing
# the config file (see above).
if [ ! -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ]; then
    echo "server {
        listen 80;
        server_name $DOMAIN;
        location ~ .well-known/acme-challenge {
            root /usr/share/nginx/html;
            default_type text/plain;
        }
    }" > /etc/nginx/conf.d/$APP_NAME.conf
    service nginx reload
    certbot -n --nginx -d $DOMAIN -m jean@jeancochrane.com --agree-tos
fi

# Install Jinja into the virtual environment and run the render_configs.py
# script.
$UV pip install --python $VENV_DIR/bin/python "Jinja2>=3.1,<4"
$VENV_DIR/bin/python $PROJECT_DIR/scripts/render_configs.py $DEPLOYMENT_ID $DEPLOYMENT_GROUP_NAME $DOMAIN $APP_NAME
