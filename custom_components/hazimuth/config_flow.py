"""Set up a single map and flight feed for this Home Assistant installation."""

try:
    import probatio as vol
except ImportError:
    import voluptuous as vol

from homeassistant.config_entries import ConfigFlow

from . import DOMAIN
from .aircraft import map_center


class HAzimuthConfigFlow(ConfigFlow, domain=DOMAIN):
    """Use Home Assistant's location unless a different map center is requested."""

    VERSION = 1

    async def async_step_user(self, user_input=None):
        """Review location sharing before enabling the integration."""
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        return self._form("user", user_input)

    async def async_step_reconfigure(self, user_input=None):
        """Change the aircraft preference or location without editing files."""
        return self._form("reconfigure", user_input, self._get_reconfigure_entry())

    def _form(self, step, user_input, entry=None):
        previous = entry.data if entry else {}
        errors = {}
        if user_input is not None:
            try:
                map_center(user_input, self.hass.config)
            except ValueError:
                errors["center"] = "invalid_center"
            else:
                if entry:
                    return self.async_update_reload_and_abort(entry, data=user_input)
                return self.async_create_entry(title="HAzimuth", data=user_input)
        return self.async_show_form(
            step_id=step,
            data_schema=vol.Schema({
                vol.Required("aircraft", default=previous.get("aircraft", True)): bool,
                vol.Optional("center", description={"suggested_value": previous.get("center", "")}): str,
            }),
            errors=errors,
        )
