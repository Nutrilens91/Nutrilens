"""nutrirec: learned ordering of candidates the NutriLens rules engine already declared eligible.

Three rules hold everywhere in this package:

1. The service only orders the ids it is sent.
2. No allergen or condition rule is implemented here. Rule-based features arrive already computed.
3. Nothing here calls an outside product API. The package reads Postgres only.
"""

__version__ = "0.1.0"
