from typing import Optional
from pydantic import BaseModel, Field, model_validator


class InventoryEdit(BaseModel):
    model_config = {'extra': 'forbid', 'str_strip_whitespace': True}
    revision: str = Field(pattern=r'^[a-f0-9]{64}$')
    request_id: str = Field(min_length=1, max_length=128)
    item_name: Optional[str] = Field(default=None, min_length=1, max_length=150)
    variant_label: Optional[str] = Field(default=None, min_length=1, max_length=150)
    default_unit_price: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    unit_cost: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    reorder_level: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    current_stock: Optional[float] = Field(default=None, allow_inf_nan=False)

    @model_validator(mode='after')
    def supplied_fields(self):
        for name in self.model_fields_set - {'unit_cost'}:
            if getattr(self, name) is None:
                raise ValueError(f'{name} cannot be null')
        return self
